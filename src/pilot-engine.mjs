/**
 * DeepDive Pilot in-program loop.
 *
 * Runs inside one cua_run_code program. It asks the Host's loopback pilot
 * endpoint for each decision, executes the returned normalized DeepDive steps
 * with the existing engineMain runner, and returns a compact payload. This
 * function is serialized with Function#toString; keep it self-contained apart
 * from its four arguments.
 */
export async function pilotMain(cua, plan, inspect, engineMain) {
  const started = Date.now();
  const now = () => Date.now();
  const budget = plan.timeoutMs ?? 120000;
  const deadline = started + budget - 350;
  const noop = () => {};
  const images = [];
  const executed = [];
  const session = { apps: new Map(), windows: new Map() };
  let windowSelector = plan.window;
  const clip = (value, max) => {
    const text = String(value ?? '');
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };

  const stepPlan = (steps, timeoutMs) => ({
    description: plan.description,
    app: plan.app,
    ...(windowSelector === undefined ? {} : { window: windowSelector }),
    ...(plan.windows !== undefined && Object.keys(plan.windows).length > 0 ? { windows: plan.windows } : {}),
    steps,
    timeoutMs: Math.max(750, Math.floor(timeoutMs)),
    locateTimeoutMs: plan.locateTimeoutMs,
    pollMs: plan.pollMs,
    maxElements: plan.maxElements,
    maxDepth: plan.maxDepth,
    waitMode: plan.waitMode,
    vision: plan.vision,
    ...(plan.vision !== 'off' && plan.bridge !== undefined ? { visionBridge: plan.bridge } : {}),
    ...(plan.bridge === undefined ? {} : { progressBridge: plan.bridge }),
  });

  const post = async (pathName, body, minTimeoutMs) => {
    const remaining = deadline - now();
    if (remaining <= 250) throw new Error(`Pilot time budget exhausted after ${budget} ms`);
    const response = await fetch(`${plan.bridge.url}${pathName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-deepdive-bridge': plan.bridge.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1, Math.min(120000, minTimeoutMs, remaining))),
    });
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(`Pilot bridge returned non-JSON output (HTTP ${response.status})`);
    }
    if (!response.ok) throw new Error(data?.error?.message ?? `Pilot bridge returned HTTP ${response.status}`);
    return data;
  };

  const compactResult = payload => ({
    ok: payload.ok,
    steps: payload.steps.map(step => ({
      op: step.op,
      ...(step.window === undefined ? {} : { window: step.window }),
      ...(step.name === undefined ? {} : { name: step.name }),
      ms: step.ms,
      detail: clip(step.detail, 240),
    })),
    ...(payload.error === undefined ? {} : {
      error: {
        code: payload.error.code,
        ...(payload.error.step === undefined ? {} : { step: payload.error.step }),
        message: clip(payload.error.message, 700),
      },
    }),
  });

  let observation;
  let currentWindow;
  let lastResult;
  let iteration = 0;

  try {
    while (true) {
      if (now() >= deadline - 350) throw new Error(`Pilot time budget exhausted after ${budget} ms`);
      if (iteration > (plan.maxModelCalls ?? 8) + 3) throw new Error('Pilot decision loop exceeded its safety bound');

      const observeRun = await engineMain(cua, stepPlan([{
        op: 'observe',
        name: 'pilot observation',
        show: true,
        maxElements: plan.maxElements,
        maxDepth: plan.maxDepth,
        limit: plan.observeLimit,
      }], Math.min(30000, deadline - now() - 50)), noop, { session });
      if (observeRun.payload.ok !== true) {
        throw new Error(`Pilot observation failed: ${observeRun.payload.error?.message ?? 'unknown observation error'}`);
      }
      observation = observeRun.payload.observation;
      currentWindow = observeRun.payload.window;
      if (currentWindow?.id !== undefined) windowSelector = { id: String(currentWindow.id) };

      iteration += 1;
      const decision = await post('/pilot/decide', {
        iteration,
        observation: {
          window: currentWindow,
          windows: observeRun.payload.windows ?? [],
          text: observation,
        },
        lastResult,
        remainingMs: Math.max(0, deadline - now()),
      }, 30000);
      if (decision.type === 'done') {
        const success = decision.success !== false;
        const payload = {
          ok: success,
          kind: 'pilot',
          description: plan.description,
          goal: plan.goal,
          app: plan.app,
          window: currentWindow,
          status: success ? 'done' : 'blocked',
          summary: clip(decision.summary ?? '', 1600),
          evidence: clip(decision.evidence ?? '', 2400),
          steps: executed,
          observation,
          timing: { totalMs: now() - started },
          ...(success ? {} : { error: { code: 'PILOT_BLOCKED', message: clip(decision.summary || 'Pilot reported that the goal is blocked', 1200) } }),
        };
        return { payload, images };
      }
      if (decision.type === 'fail') {
        throw new Error(decision.message ?? 'Pilot stopped by the Host policy');
      }
      if (decision.type !== 'actions' || !Array.isArray(decision.actions) || decision.actions.length === 0) {
        throw new Error('Pilot bridge returned an invalid decision');
      }
      if (now() >= deadline - 500) throw new Error(`Pilot time budget exhausted after ${budget} ms`);
      const actionRun = await engineMain(cua, stepPlan(decision.actions, Math.min(30000, deadline - now() - 50)), noop, { session });
      for (const image of actionRun.images) images.push(image);
      for (const step of actionRun.payload.steps) {
        executed.push({ ...step, n: executed.length + 1 });
      }
      lastResult = compactResult(actionRun.payload);
    }
  } catch (error) {
    return {
      payload: {
        ok: false,
        kind: 'pilot',
        description: plan.description,
        goal: plan.goal,
        app: plan.app,
        ...(currentWindow === undefined ? {} : { window: currentWindow }),
        status: 'failed',
        summary: '',
        evidence: '',
        steps: executed,
        ...(observation === undefined ? {} : { observation }),
        error: { code: 'PILOT_FAILED', message: clip(error?.message ?? String(error), 1200) },
        timing: { totalMs: now() - started },
      },
      images,
    };
  }
}
