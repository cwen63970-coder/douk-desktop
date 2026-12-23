import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { applyReduceMotion, applyTheme, getReduceMotion, getTheme } from "./lib/uiPrefs";
import "./styles.css";

applyTheme(getTheme());
applyReduceMotion(getReduceMotion());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
