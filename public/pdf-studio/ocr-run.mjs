// OCR runs own their workers, loading tasks and render buffers. Never let a
// cancelled run publish or advance another page, even if a promise resolves late.
function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) {
      // The operation may already have been started by the caller.
      Promise.resolve(promise).catch(() => {});
      abort();
      return;
    }
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve(promise).then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', abort);
    });
  });
}

function readFile(file, signal) {
  const reader = new FileReader();
  const abort = () => reader.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', abort, {once: true});
  return new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(signal.reason);
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    reader.readAsArrayBuffer(file);
  });
}

export async function recognizePdf({file, assets, selectPages, scale, signal: userSignal, progress}) {
  const controller = new AbortController();
  const signal = controller.signal;
  const relay = () => controller.abort(userSignal.reason);
  let nativeWorker, worker, documentTask, renderTask, canvas, page, timer;
  let workerStopped = false;
  const stopWorker = () => {
    if (!nativeWorker || workerStopped) return;
    workerStopped = true;
    nativeWorker.terminate();
    nativeWorker.onmessage = null;
    nativeWorker.onerror = null;
  };
  const stopResources = () => {
    stopWorker();
    renderTask?.cancel();
  };
  const fail = message => controller.abort(new Error(message));
  userSignal.addEventListener('abort', relay, {once: true});
  signal.addEventListener('abort', stopResources, {once: true});
  if (userSignal.aborted) relay();
  const wait = promise => abortable(promise, signal);
  const step = (message, completed, total) => {
    signal.throwIfAborted();
    progress(message, completed, total);
  };
  try {
    step('Starting OCR…');
    const {createTesseract} = await wait(import('./tesseract-controlled.mjs'));
    signal.throwIfAborted();
    // Construct the actual worker immediately and retain its handle even if the
    // vendor initialization promise is still pending (or never resolves).
    function TrackedWorker(...args) {
      signal.throwIfAborted();
      nativeWorker = new Worker(...args);
      nativeWorker.addEventListener('error', () => fail('Could not load or run the OCR engine.'), {once: true});
      return nativeWorker;
    }
    timer = setTimeout(() => fail('OCR startup timed out. Try again.'), 45000);
    worker = await wait(createTesseract(TrackedWorker).createWorker('eng', 1, {
      langPath: new URL('/pdf-studio/languages', location.origin).href,
      cacheMethod: 'none',
      workerPath: assets.ocr,
      workerBlobURL: false,
      corePath: assets.core,
      errorHandler: () => fail('Could not load or run the OCR engine. Try again.')
    }));
    clearTimeout(timer);
    signal.throwIfAborted();

    const lib = await wait(import(assets.pdf));
    lib.GlobalWorkerOptions.workerSrc = assets.worker;
    const data = await readFile(file, signal);
    signal.throwIfAborted();
    documentTask = lib.getDocument({data, isEvalSupported: false, useSystemFonts: true, useWasm: false});
    const source = await wait(documentTask.promise);
    const wanted = selectPages(source.numPages), texts = [];
    for (const [order, pageNo] of wanted.entries()) {
      step('Rendering page ' + (order + 1) + ' of ' + wanted.length + '…', order, wanted.length);
      page = await wait(source.getPage(pageNo + 1));
      try {
        signal.throwIfAborted();
        const viewport = page.getViewport({scale});
        if (!(viewport.width * viewport.height < 32000000)) throw Error('Page too large. Try a lower resolution.');
        canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        renderTask = page.render({canvasContext: canvas.getContext('2d'),viewport});
        await wait(renderTask.promise);
        renderTask = null;
        step('Recognizing page ' + (order + 1) + ' of ' + wanted.length + '…', order, wanted.length);
        const result = await wait(worker.recognize(canvas));
        signal.throwIfAborted();
        texts.push(result.data.text);
        step('Recognized ' + (order + 1) + ' of ' + wanted.length, order + 1, wanted.length);
      } finally {
        if (renderTask) {
          renderTask.cancel();
          await renderTask.promise.catch(() => {});
          renderTask = null;
        }
        if (canvas) {canvas.width = 0; canvas.height = 0; canvas = null;}
        page?.cleanup();
        page = null;
      }
    }
    const text = texts.join('\n\n');
    if (!text.trim()) throw Error('No readable text found. For a scan, try OCR with a higher resolution.');
    signal.throwIfAborted();
    return text;
  } finally {
    clearTimeout(timer);
    stopWorker();
    // Also drop Tesseract's reference once its API is available. Calling
    // terminate twice on a native Worker is harmless.
    await worker?.terminate();
    try {await documentTask?.destroy();} finally {
      userSignal.removeEventListener('abort', relay);
      signal.removeEventListener('abort', stopResources);
    }
  }
}
