importScripts('/collect.js');
collectShared().then((data) => postMessage(data), (error) => postMessage({ error: String(error) }));
