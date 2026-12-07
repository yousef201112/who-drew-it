/* qr.js — توليد QR Code داخل المتصفح */

(function (global) {
  "use strict";

  function qrDataUrl(text, cellSize) {
    if (typeof global.qrcode !== "function" || !text) return "";
    try {
      const qr = global.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      const svg = qr.createSvgTag({ cellSize: cellSize || 5, margin: 2, scalable: true });
      return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    } catch (e) {
      console.warn("[qr] failed", e);
      return "";
    }
  }

  global.qrDataUrl = qrDataUrl;
})(typeof globalThis !== "undefined" ? globalThis : this);
