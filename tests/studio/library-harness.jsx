import { createRoot } from "react-dom/client";
import { LibraryHost, LibraryPreview } from "../../src/design-system/LibraryPreview";

const container = document.createElement("section");
Object.assign(container.style, { position: "fixed", top: "0", zIndex: "1000", width: "350px", height: "200px" });
document.body.append(container);
const root = createRoot(container);
const session = { baseUrl: window.workbenchPreviewBaseUrl, token: window.workbenchPreviewToken, status: "running" };
window.renderLibrary = props => root.render(
  <LibraryHost session={session}>
    {props && <LibraryPreview session={session} context={{ providers: [] }} {...props} />}
  </LibraryHost>
);
