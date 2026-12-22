// Photoshop ExtendScript runner. plan_content_aware.py prepends:
//   var PS_JOB = {...};
// Edit only ASCII working copies; originals are never touched by this script.
(function () {
    var job = PS_JOB;
    var log = new File(job.log);
    log.encoding = "UTF-8";
    log.open("w");
    function say(s) { log.writeln(s); }
    var oldUnits = app.preferences.rulerUnits;
    var oldDialogs = app.displayDialogs;
    var mode = DocumentMode.RGB;
    try {
        app.displayDialogs = DialogModes.NO;
        app.preferences.rulerUnits = Units.PIXELS;
        say("START jobs=" + job.jobs.length + " photoshop=" + app.version);
        for (var k = 0; k < job.jobs.length; k++) {
            var j = job.jobs[k];
            var doc = null;
            try {
                doc = app.open(new File(j.input));
                say("OPEN " + j.id + " " + doc.width.value + "x" + doc.height.value + " mode=" + doc.mode);
                for (var r = 0; r < j.rects.length; r++) {
                    var box = j.rects[r];
                    var x1 = box[0], y1 = box[1], x2 = box[2], y2 = box[3];
                    doc.selection.select(
                        [[x1,y1],[x2,y1],[x2,y2],[x1,y2]],
                        r === 0 ? SelectionType.REPLACE : SelectionType.EXTEND,
                        0, false
                    );
                }
                var d = new ActionDescriptor();
                d.putEnumerated(charIDToTypeID("Usng"), charIDToTypeID("FlCn"), stringIDToTypeID("contentAware"));
                d.putUnitDouble(charIDToTypeID("Opct"), charIDToTypeID("#Prc"), 100);
                d.putEnumerated(charIDToTypeID("Md  "), charIDToTypeID("BlnM"), charIDToTypeID("Nrml"));
                d.putBoolean(stringIDToTypeID("colorAdaptation"), job.colorAdaptation);
                executeAction(charIDToTypeID("Fl  "), d, DialogModes.NO);
                doc.selection.deselect();
                var target = new File(j.output);
                var low = j.output.toLowerCase();
                var options;
                if (/\.png$/.test(low)) {
                    options = new PNGSaveOptions();
                    options.compression = 6;
                    options.interlaced = false;
                } else if (/\.jpe?g$/.test(low)) {
                    options = new JPEGSaveOptions();
                    options.quality = job.quality;
                    options.embedColorProfile = true;
                    options.formatOptions = FormatOptions.STANDARDBASELINE;
                    options.matte = MatteType.NONE;
                } else {
                    throw new Error("Runner saves JPEG or PNG outputs only.");
                }
                doc.saveAs(target, options, true, Extension.LOWERCASE);
                say("OK " + j.id + " bytes=" + target.length);
            } catch (inner) {
                say("ERROR " + j.id + " " + inner + " line=" + inner.line);
            } finally {
                if (doc) {
                    try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (closeError) { say("CLOSE ERROR " + j.id + " " + closeError); }
                }
            }
        }
        say("ALLDONE");
    } catch (fatal) {
        say("FATAL " + fatal + " line=" + fatal.line);
    } finally {
        app.preferences.rulerUnits = oldUnits;
        app.displayDialogs = oldDialogs;
        log.close();
    }
})();
