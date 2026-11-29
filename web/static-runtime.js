/*!
 * mdview — 静态站点运行时
 * 普通经典脚本（非 module），由 `mdview build` 派生的 index.html 在 app.js
 * 之前同步注入执行。职责：把 app.js 对 /api/* 的请求重定向到预渲染的
 * 静态 JSON，并关闭 EventSource（静态托管下没有后端）。
 *
 * 本文件只暴露 window.__MDVIEW_STATIC__，其余实现全部封装在 IIFE 内。
 */
(function () {
  "use strict";

  window.__MDVIEW_STATIC__ = true;

  var originalFetch =
    typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  /* UTF-8 的 base64url（无填充，+→-、/→_），与 Node 的
     Buffer.toString('base64url') 结果一致，例如 "sub/c.md" → "c3ViL2MubWQ"。 */
  function b64url(value) {
    var text = String(value == null ? "" : value);
    var bytes = new TextEncoder().encode(text);
    var binary = "";
    for (var i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function jsonResponse(body) {
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
  }

  var SYNTHETIC = {
    diff: {
      worktreeId: 0,
      path: "",
      gitRepo: false,
      status: "none",
      hasChanges: false,
      oldHtml: "",
      newHtml: "",
    },
    history: {
      worktreeId: 0,
      path: "",
      gitRepo: false,
      commits: [],
    },
    "commit-diff": {
      worktreeId: 0,
      path: "",
      gitRepo: false,
      sha: "",
      shortSha: "",
      subject: "",
      author: "",
      date: "",
      oldHtml: "",
      newHtml: "",
    },
  };

  function requestUrl(input) {
    try {
      var raw =
        typeof input === "string"
          ? input
          : input && input.url
            ? input.url
            : String(input);
      return new URL(raw, window.location.href);
    } catch (err) {
      return null;
    }
  }

  function staticFile(relative) {
    return new URL(relative, document.baseURI);
  }

  if (originalFetch) {
    window.fetch = function (input, init) {
      var url = requestUrl(input);
      var marker = "/api/";
      var index = url ? url.pathname.indexOf(marker) : -1;

      if (index === -1) {
        // 非 /api/ 请求原样透传。
        return originalFetch(input, init);
      }

      var name = url.pathname.slice(index + marker.length).split("/")[0];

      if (name === "info") {
        return originalFetch(staticFile("api/info.json"), init);
      }
      if (name === "tree") {
        return originalFetch(staticFile("api/tree.json"), init);
      }
      if (name === "doc") {
        var path = url.searchParams.get("path") || "";
        return originalFetch(staticFile("api/doc/" + b64url(path) + ".json"), init);
      }
      if (Object.prototype.hasOwnProperty.call(SYNTHETIC, name)) {
        return jsonResponse(SYNTHETIC[name]);
      }

      // 其它 /api/* 与原 fetch 透传，避免误伤未知接口。
      return originalFetch(input, init);
    };
  }

  try {
    // 静态托管没有 SSE 端点，令 app.js 的 connectEvents 走到「实时更新不可用」。
    window.EventSource = undefined;
  } catch (err) {
    /* 某些环境下属性不可写，忽略即可。 */
  }
})();
