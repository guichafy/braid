// Evaluated only in the trusted wrapper. No port or handler terminates in Tauri.
const target = document.querySelector("iframe")?.contentWindow;
if (!target || target === window) return false;
return await new Promise(resolve => {
  const { port1, port2 } = new MessageChannel();
  let reportFailure;
  window.previewFailure = new Promise(fail => { reportFailure = fail; });
  let ready = false;
  port1.onmessage = ({ data }) => {
    if (!data || data.revision !== revision || Object.keys(data).length !== 2) return;
    if (data.type === "error") {
      window.previewUpdate = null;
      port1.close();
      reportFailure();
      resolve(false);
    } else if (data.type === "ready" && !ready) {
      ready = true;
      window.previewUpdate = tree => {
        port1.postMessage({ revision, type: "example", tree });
        return true;
      };
      resolve(true);
    }
  };
  target.postMessage(revision, "*", [port2]);
});
