import "./fonts.css";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { watchInstall } from "./install.js";

watchInstall(); // the browser offers installing only once, early

const root = createRoot(document.getElementById("root"));
root.render(React.createElement(App));
if (window.__korechatReady) window.__korechatReady();
