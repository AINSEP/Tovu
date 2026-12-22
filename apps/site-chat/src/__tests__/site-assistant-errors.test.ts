import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NO_REPLY_REASON, visitorFacingError } from "../site-assistant-errors";

describe("visitorFacingError", () => {
  it("keeps the server's reason and drops its trailing period so the sentence reads once", () => {
    assert.equal(visitorFacingError({ error: new Error("Visitor AI is off.") }).message, "Couldn't get an answer: Visitor AI is off. Try again.");
  });

  it("stringifies a non-Error reason", () => {
    assert.equal(visitorFacingError({ error: NO_REPLY_REASON }).message, "Couldn't get an answer: the assistant sent no reply. Try again.");
  });

  it("gives page recovery guidance when the message is blank", () => {
    assert.equal(visitorFacingError({ error: new Error("  ") }).message, "Couldn't get an answer from this site. Reload the page and try again.");
    assert.equal(visitorFacingError({ error: undefined }).message, "Couldn't get an answer from this site. Reload the page and try again.");
  });

  it("maps each browser's fetch network TypeError to one plain reason", () => {
    for (const raw of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
      assert.equal(visitorFacingError({ error: new TypeError(raw) }).message, "Couldn't get an answer: couldn't reach the site. Try again.");
    }
  });

  it("passes a non-network TypeError's own message through", () => {
    assert.equal(visitorFacingError({ error: new TypeError("x is not a function") }).message, "Couldn't get an answer: x is not a function. Try again.");
  });
});

it("normalizes trailing punctuation and preserves the original cause for diagnostics", () => {
  const original = new Error("  The provider is unavailable!...  ");
  const error = visitorFacingError({ error: original });
  assert.equal(error.message, "Couldn't get an answer: The provider is unavailable. Try again.");
  assert.equal(error.cause, original);
  const punctuationOnly = visitorFacingError({ error: " .! " });
  assert.equal(punctuationOnly.message, "Couldn't get an answer from this site. Reload the page and try again.");
  assert.equal(punctuationOnly.cause, " .! ");
});

it("does not mistake a server message containing a network phrase for a browser fetch failure", () => {
  const original = new Error("Load failed because the article was removed.");
  const error = visitorFacingError({ error: original });
  assert.equal(error.message, "Couldn't get an answer: Load failed because the article was removed. Try again.");
  assert.equal(error.cause, original);

  it("words the failure in the page's language, keeping a server reason as sent", () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { lang: "es-MX" } } });
    try {
      assert.equal(visitorFacingError({ error: new TypeError("Failed to fetch") }).message, "No se pudo obtener una respuesta: no se pudo conectar con el sitio. Inténtalo de nuevo.");
      assert.equal(visitorFacingError({ error: new Error("Visitor AI is off.") }).message, "No se pudo obtener una respuesta: Visitor AI is off. Inténtalo de nuevo.");
      assert.equal(visitorFacingError({ error: undefined }).message, "No se pudo obtener una respuesta de este sitio. Vuelve a cargar la página e inténtalo de nuevo.");
    } finally {
      if (previous) Object.defineProperty(globalThis, "document", previous);
      else Reflect.deleteProperty(globalThis, "document");
    }
  });
});
