import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import Overlay from "./Overlay";

// ?overlay=1 (или #overlay) — прозрачное окно «Альфред на рабочем столе»
const isOverlay = new URLSearchParams(location.search).has("overlay") || location.hash === "#overlay";
if (isOverlay) document.documentElement.classList.add("overlay-mode");

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isOverlay ? <Overlay /> : <App />}</StrictMode>,
);
