import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { MiniPlayer } from "./components/MiniPlayer";
import "./styles.css";

const params = new URLSearchParams(window.location.search);
const miniKind = params.get("mini");
const miniPath = params.get("p");
const root = document.getElementById("root")!;

if ((miniKind === "video" || miniKind === "audio") && miniPath) {
  // Mini player window: only the small media player, no full app.
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <MiniPlayer kind={miniKind} path={miniPath} />
    </React.StrictMode>,
  );
} else {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
