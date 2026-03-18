// Injected into the Preply page context to intercept GraphQL fetch calls.
// Handles both /graphql and /graphql/v2/ endpoints.

(function () {
  const log = (...a) => console.log("[PreplyFlashcards injected]", ...a);
  const originalFetch = window.fetch;

  // Stored info for the ChatAndMessages request — used to replay with pagination cursors.
  let chatRequestInfo = null; // { url, options }

  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);

    try {
      const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (!url.includes("/graphql")) return response;

      const options = args[1] || {};
      let requestBody = null;
      if (options.body && typeof options.body === "string") {
        try { requestBody = JSON.parse(options.body); } catch (_) {}
      }

      const opName = Array.isArray(requestBody)
        ? requestBody.map((r) => r.operationName).join(",")
        : requestBody?.operationName;

      log("intercepted", opName, url);

      const isChatAndMessages =
        requestBody?.operationName === "ChatAndMessages" ||
        (Array.isArray(requestBody) &&
          requestBody.some((r) => r.operationName === "ChatAndMessages"));

      if (isChatAndMessages) {
        // Strip AbortSignal and any existing pagination cursors so that
        // replaying always starts from the latest messages, regardless of
        // whether this request was captured from initial load or a scroll.
        const cleanOptions = { ...options };
        delete cleanOptions.signal;
        if (cleanOptions.body) {
          try {
            let body = JSON.parse(cleanOptions.body);
            const clean = (op) => {
              if (op.operationName !== "ChatAndMessages") return op;
              const vars = { ...op.variables };
              delete vars.lastId;
              delete vars.before;
              return { ...op, variables: vars };
            };
            body = Array.isArray(body) ? body.map(clean) : clean(body);
            cleanOptions.body = JSON.stringify(body);
          } catch (_) {}
        }
        chatRequestInfo = { url, options: cleanOptions };
        log("captured ChatAndMessages request (cleaned)");
      }

      const clone = response.clone();
      clone.json().then(processResponse).catch((e) => log("clone.json() error for", opName, ":", e.message));
    } catch (err) {
      log("fetch intercept error", err);
    }

    return response;
  };

  // ── Response processing ────────────────────────────────────────────────────

  function processResponse(json) {
    if (!json) return;

    if (Array.isArray(json)) {
      log("processResponse: batched array, length:", json.length);
      for (const item of json) processResponse(item);
      return;
    }

    if (json.data) {
      log("processResponse: data keys =", Object.keys(json.data).join(", "));
      if (json.data.chat) {
        log("processResponse: chat keys =", Object.keys(json.data.chat).join(", "));
        if (json.data.chat.messages) {
          log("processResponse: messages keys =", Object.keys(json.data.chat.messages).join(", "));
        }
      }
    }

    if (json?.data?.chat?.messages?.nodes) {
      const chat = json.data.chat;
      const tutorId = chat.collocutorUser?.id ?? null;
      const { nodes, hasOlder, hasNext } = chat.messages;

      log(`chat response: ${nodes.length} msgs, hasOlder=${hasOlder || hasNext}, tutorId=${tutorId}`);

      const tutorMessages = nodes.filter(
        (m) => m.authorId != null &&
          (tutorId === null || m.authorId === tutorId) &&
          !m.systemMessageType
      );

      log(`  → ${tutorMessages.length} tutor messages`);

      if (tutorMessages.length > 0) {
        window.dispatchEvent(new CustomEvent("__preply_messages__", {
          detail: { messages: tutorMessages, tutorId },
        }));
      }

      const ids = nodes.map((m) => m.id).filter(Boolean);
      const oldestId = ids.length ? Math.min(...ids) : null;
      log(`  → oldestId=${oldestId}, dispatching __preply_chat_meta__`);

      window.dispatchEvent(new CustomEvent("__preply_chat_meta__", {
        detail: {
          hasOlder: !!(hasOlder || hasNext),
          oldestId,
          chatId: chat.id,
          tutorId,
          totalInBatch: nodes.length,
        },
      }));
      return;
    }

    if (json?.data?.message?.body && json.data.message.authorId != null) {
      if (!json.data.message.systemMessageType) {
        window.dispatchEvent(new CustomEvent("__preply_messages__", {
          detail: { messages: [json.data.message] },
        }));
      }
      return;
    }

    if (Array.isArray(json)) {
      for (const item of json) processResponse(item);
    }
  }

  // ── Ping: content script fires this to check if we're ready ───────────────
  // Replays the last captured ChatAndMessages request (no cursor) so that
  // processResponse re-fires __preply_chat_meta__, which content.js uses to
  // start the scan even when the chat was already loaded.

  window.addEventListener("__preply_ping__", async () => {
    log("ping received, chatRequestInfo=", !!chatRequestInfo);
    if (!chatRequestInfo) {
      window.dispatchEvent(new CustomEvent("__preply_chat_meta__", {
        detail: { hasOlder: false, error: "no_request_captured" },
      }));
      return;
    }
    try {
      const response = await originalFetch(chatRequestInfo.url, chatRequestInfo.options);
      const json = await response.json();
      log("ping: replayed request, processing response");
      processResponse(json);
    } catch (err) {
      log("ping replay error:", err);
      window.dispatchEvent(new CustomEvent("__preply_chat_meta__", {
        detail: { hasOlder: false, error: String(err) },
      }));
    }
  });

  // ── Fetch older page ───────────────────────────────────────────────────────

  window.addEventListener("__preply_fetch_older__", async (e) => {
    const { beforeId } = e.detail;
    log("fetch_older: beforeId=", beforeId);

    if (!chatRequestInfo) {
      log("fetch_older: no chatRequestInfo captured yet");
      window.dispatchEvent(new CustomEvent("__preply_chat_meta__", {
        detail: { hasOlder: false, error: "no_request_captured" },
      }));
      return;
    }

    try {
      const opts = { ...chatRequestInfo.options };

      if (opts.body && beforeId != null) {
        let body = JSON.parse(opts.body);

        const patchOp = (op) => {
          if (op.operationName !== "ChatAndMessages") return op;
          // Preply paginates via `lastId` ("give me messages with id < lastId").
          // The `before` field is unrelated and must be removed to avoid conflicts.
          const vars = { ...op.variables, lastId: beforeId };
          delete vars.before;
          log("patched variables:", vars);
          return { ...op, variables: vars };
        };

        body = Array.isArray(body) ? body.map(patchOp) : patchOp(body);
        opts.body = JSON.stringify(body);
      } else {
        log("fetch_older: beforeId is null, replaying original request");
      }

      const response = await originalFetch(chatRequestInfo.url, opts);
      const json = await response.json();
      processResponse(json);
    } catch (err) {
      log("fetch_older error:", err);
      window.dispatchEvent(new CustomEvent("__preply_chat_meta__", {
        detail: { hasOlder: false, error: String(err) },
      }));
    }
  });
})();
