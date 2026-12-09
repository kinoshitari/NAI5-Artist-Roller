import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./style.css";
import "./chat/chat.css";
import "./chat/reply.css";
import "./imagegen/image.css";
import "./theme.css";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
