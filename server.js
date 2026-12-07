/*
 * server.js — سيرفر ملفات ثابت (اختياري)
 * اللعبة نفسها كلها في المتصفح (P2P)، والسيرفر ده للتجربة المحلية فقط.
 */

const path = require("path");
const http = require("http");
const os = require("os");
const express = require("express");

const app = express();
app.use(express.static(__dirname, { dotfiles: "ignore" }));

app.get("/health", (req, res) => res.type("text").send("ok"));

const PORT = process.env.PORT || 3000;
const server = http.createServer(app);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`مين رسمها؟ يعمل على http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        console.log(`  الشبكة المحلية: http://${net.address}:${PORT}`);
      }
    }
  }
});
