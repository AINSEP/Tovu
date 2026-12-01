import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { installLazyChatLoader } from '@jini-ai/chat/browser/lazy-loader';
import { startSiteChatLoader } from '../loader-host';

import {
  clearPersistedState,
  clearSiteAssistantState,
  loadPersistedState,
  loadSiteAssistantState,
  saveSiteAssistantState,
  savePersistedState,
  TRANSCRIPT_STORAGE_KEY,
  siteStorageKey,
} from "../session-store";

/**
 * SPEC-046 REQ-1/REQ-2. Merged from the former `transcript-storage.test.ts` + `action-queue.test.ts`
 * when both source files collapsed into `session-store.ts` — every test body below is unchanged from
 * those two files; only the import and the shared `FakeStorage` helper were consolidated. Run:
 * `node --import tsx --test apps/site-chat/src/__tests__/session-store.test.ts` from the repo root.
 */

const ACTION_QUEUE_STORAGE_KEY = "tovu.site-assistant.action-queue.v1";

class FakeStorage implements Storage {
  private data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

function message(id: string, role: "user" | "assistant", content: string) {
  return { id, role, content };
}

describe("transcript-storage", () => {
  describe("loadPersistedState — fail-soft rehydrate", () => {
    it("returns the empty default when nothing is stored", () => {
      const storage = new FakeStorage();
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
    });

    it("rehydrates a validly-shaped entry", () => {
      const storage = new FakeStorage();
      const state = { open: true, messages: [message("1", "user", "hi")] };
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(state));
      assert.deepEqual(loadPersistedState(storage), state);
    });

    it("clears the key and starts empty on malformed JSON", () => {
      const storage = new FakeStorage();
      storage.setItem(TRANSCRIPT_STORAGE_KEY, "{not valid json");
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null, "the corrupt entry must be cleared, not left behind");
    });

    it("clears the key and starts empty when the envelope is not an object", () => {
      const storage = new FakeStorage();
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(["not", "an", "object"]));
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
    });

    it("clears the key and starts empty when open is the wrong type", () => {
      const storage = new FakeStorage();
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify({ open: "yes", messages: [] }));
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
    });

    it("clears the whole entry when a message's id is not a string", () => {
      const storage = new FakeStorage();
      const poisoned = { open: true, messages: [{ id: 42, role: "user", content: "fine" }] };
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(poisoned));
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
    });

    it("clears the whole entry when a message's content is not a string", () => {
      const storage = new FakeStorage();
      const poisoned = { open: true, messages: [{ id: "1", role: "user", content: 42 }] };
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(poisoned));
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
    });

    it("clears the whole entry when a message entry is not an object at all", () => {
      const storage = new FakeStorage();
      const poisoned = { open: true, messages: [message("1", "user", "fine"), "not an object"] };
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(poisoned));
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
    });

    it("clears the whole entry when even one message in the array is wrong-shaped", () => {
      const storage = new FakeStorage();
      const poisoned = {
        open: true,
        messages: [message("1", "user", "fine"), { id: "2", role: "villain", content: "bad role" }],
      };
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(poisoned));
      assert.deepEqual(
        loadPersistedState(storage),
        { open: false, messages: [] },
        "no partial recovery — one bad message clears the entire stored entry, not just itself",
      );
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
    });

    it("never throws when storage access itself throws", () => {
      const throwing: Storage = {
        length: 0,
        clear: () => {},
        key: () => null,
        getItem: () => {
          throw new DOMException("blocked", "SecurityError");
        },
        removeItem: () => {},
        setItem: () => {},
      };
      assert.doesNotThrow(() => loadPersistedState(throwing));
      assert.deepEqual(loadPersistedState(throwing), { open: false, messages: [] });
    });
  });

  describe("savePersistedState — bounded, oldest-dropped-first", () => {
    it("surfaces circular-message serialization failures without overwriting the saved thread", () => {
      const storage = new FakeStorage();
      const previous = { open: true, messages: [message("saved", "assistant", "Keep this reply")] };
      storage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(previous));
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const next = { open: false, messages: [{ ...message("new", "user", "Unserializable turn"), metadata: circular }] };

      assert.throws(() => savePersistedState({ storage, state: next }), {
        name: "TypeError", message: /circular/i,
      });
      assert.deepEqual(loadPersistedState(storage), previous);
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), JSON.stringify(previous));
    });

    it("round-trips through loadPersistedState", () => {
      const storage = new FakeStorage();
      const state = { open: true, messages: [message("1", "user", "hello"), message("2", "assistant", "hi there")] };
      savePersistedState({ storage, state });
      assert.deepEqual(loadPersistedState(storage), state);
    });

    it("drops the oldest messages first once the count cap is exceeded", () => {
      const storage = new FakeStorage();
      const messages = Array.from({ length: 60 }, (_, i) => message(`${i}`, "user", `turn ${i}`));
      savePersistedState({ storage, state: { open: false, messages } });
      const reloaded = loadPersistedState(storage);
      assert.equal(reloaded.messages.length, 50, "capped at MAX_MESSAGES");
      assert.equal(reloaded.messages[0]?.id, "10", "the 10 oldest were dropped, not the newest");
      assert.equal(reloaded.messages.at(-1)?.id, "59");
    });

    it("drops oldest messages first once the byte cap is exceeded, even under the count cap", () => {
      const storage = new FakeStorage();
      const big = "x".repeat(20_000);
      const messages = Array.from({ length: 15 }, (_, i) => message(`${i}`, "assistant", big));
      savePersistedState({ storage, state: { open: false, messages } });
      const reloaded = loadPersistedState(storage);
      assert.ok(reloaded.messages.length < 15, "byte cap must trim before the 50-message count cap would ever trigger");
      assert.equal(reloaded.messages.at(-1)?.id, "14", "the newest survives; oldest are dropped first");
      assert.deepEqual(reloaded.messages, messages.slice(6));
      assert.ok(Buffer.byteLength(storage.getItem(TRANSCRIPT_STORAGE_KEY)!, "utf8") <= 200_000);
    });

    it("drops a single message larger than the byte cap while retaining pane state", () => {
      const storage = new FakeStorage();
      savePersistedState({ storage, state: { open: true, messages: [message("huge", "assistant", "x".repeat(200_001))] } });
      assert.deepEqual(JSON.parse(storage.getItem(TRANSCRIPT_STORAGE_KEY)!), { open: true, messages: [] });
      assert.deepEqual(loadPersistedState(storage), { open: true, messages: [] });
    });

    for (const [character, retained] of [["界", 3], ["🙂", 2]] as const) {
      it(`enforces the UTF-8 byte cap for ${character} transcripts`, () => {
        const storage = new FakeStorage();
        const messages = Array.from({ length: 5 }, (_, i) => message(`${i}`, "assistant", character.repeat(20_000)));
        savePersistedState({ storage, state: { open: true, messages } });
        assert.deepEqual(loadPersistedState(storage), { open: true, messages: messages.slice(5 - retained) });
        assert.ok(Buffer.byteLength(storage.getItem(TRANSCRIPT_STORAGE_KEY)!, "utf8") <= 200_000);
      });
    }

    it("never throws when the underlying setItem throws (e.g. quota exceeded)", () => {
      const throwing: Storage = {
        length: 0,
        clear: () => {},
        key: () => null,
        getItem: () => null,
        removeItem: () => {},
        setItem: () => {
          throw new DOMException("quota exceeded", "QuotaExceededError");
        },
      };
      assert.doesNotThrow(() => savePersistedState({ storage: throwing, state: { open: true, messages: [message("1", "user", "x")] } }));
    });
  });

  describe("clearPersistedState", () => {
    it("removes the stored key", () => {
      const storage = new FakeStorage();
      savePersistedState({ storage, state: { open: true, messages: [message("1", "user", "x")] } });
      clearPersistedState(storage);
      assert.equal(storage.getItem(TRANSCRIPT_STORAGE_KEY), null);
      assert.deepEqual(loadPersistedState(storage), { open: false, messages: [] });
    });

    it("never throws when the underlying removeItem throws", () => {
      const throwing: Storage = {
        length: 0,
        clear: () => {},
        key: () => null,
        getItem: () => null,
        removeItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {},
      };
      assert.doesNotThrow(() => clearPersistedState(throwing));
    });
  });
});

/**
 * The five `*SiteAssistantState`/`*PageAction` exports are one-line binders bound to the REAL
 * `sessionStorage` global (see this file's own "storage encapsulation guard" below and the source
 * file's own header on why they exist at all: `SiteAssistantWidget.tsx`/`main.tsx` call these, never
 * `sessionStorage` itself). Every test above exercises the injectable `*PersistedState`/`*Action`
 * forms through `FakeStorage`, which never touches these five lines. A fresh `JSDOM` per test installs
 * a real `sessionStorage` onto `globalThis` (matching `highlight.test.ts`'s own "fresh JSDOM per
 * scenario" pattern) so each wrapper is proven to reach the actual global, not just its own
 * injectable counterpart under a fake.
 */
describe("real-sessionStorage-bound wrappers", () => {
  let dom: JSDOM;
  let savedSessionStorage: unknown;

  beforeEach(() => {
    dom = new JSDOM("", { url: "http://localhost/" });
    savedSessionStorage = (globalThis as { sessionStorage?: unknown }).sessionStorage;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = dom.window.sessionStorage;
  });

  afterEach(() => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = savedSessionStorage;
    dom.window.close();
  });

  for (const variant of ['react', 'vanilla']) it(`${variant}: a fresh unopened chat writes no browser storage and loads only after activation`, async () => {
    dom.window.document.body.innerHTML = `<div id="tovu-site-assistant-root"></div><button data-jini-chat-loader data-widget="${variant}"></button>`;
    let writes = 0;
    let loads = 0;
    let dispose = () => {};
    // Observe even transient writes, rather than just checking the final storage length.
    dom.window.Storage.prototype.setItem = () => { writes++; };
    try {
      startSiteChatLoader({
        install: args => {
          const loader = installLazyChatLoader(args);
          dispose = () => loader.dispose();
          return loader;
        },
        loadAssets: async () => { loads++; },
      }, { document: dom.window.document, location: dom.window.location, events: dom.window as unknown as Window });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(loads, 0);
      assert.equal(writes, 0);
      assert.equal(dom.window.sessionStorage.length, 0);
      assert.equal(dom.window.localStorage.length, 0);
      assert.equal(dom.window.document.cookie, '');
      dom.window.document.querySelector('button')!.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(loads, 1);
      assert.equal(dom.window.document.getElementById('tovu-site-assistant-root')!.dataset.chatOpen, 'true');
    } finally { dispose(); }
  });

  it("loadSiteAssistantState reads through to the real sessionStorage, not a private store", () => {
    const state = { open: true, messages: [message("1", "user", "hi")] };
    sessionStorage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(state));
    assert.deepEqual(loadSiteAssistantState(), state);
  });

  it("saveSiteAssistantState writes through to the real sessionStorage, not a private store", () => {
    const state = { open: false, messages: [message("1", "assistant", "hello")] };
    saveSiteAssistantState(state);
    assert.deepEqual(JSON.parse(sessionStorage.getItem(TRANSCRIPT_STORAGE_KEY) as string), state);
  });

  it("a comparison pane's wrappers read, write and clear only its own suffixed key", () => {
    dom.window.document.body.innerHTML = '<div id="tovu-site-assistant-root" data-chat-compare="react"></div>';
    const savedDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = dom.window.document;
    try {
      const visitor = { open: true, messages: [message("v", "user", "real visitor thread")] };
      const pane = { open: false, messages: [message("c", "assistant", "comparison reply")] };
      sessionStorage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(visitor));
      saveSiteAssistantState(pane);
      assert.deepEqual(JSON.parse(sessionStorage.getItem(`${TRANSCRIPT_STORAGE_KEY}.compare.react`) as string), pane);
      assert.deepEqual(loadSiteAssistantState(), pane);
      clearSiteAssistantState();
      assert.equal(sessionStorage.getItem(`${TRANSCRIPT_STORAGE_KEY}.compare.react`), null);
      assert.deepEqual(JSON.parse(sessionStorage.getItem(TRANSCRIPT_STORAGE_KEY) as string), visitor, "the visitor's real thread is untouched");
    } finally { (globalThis as { document?: unknown }).document = savedDocument; }
  });

  it("an explicit null root keeps the visitor key even when the current document is a comparison pane", () => {
    dom.window.document.body.innerHTML = '<div id="tovu-site-assistant-root" data-chat-compare="vanilla"></div>';
    const original = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    try {
      assert.equal(siteStorageKey({ key: TRANSCRIPT_STORAGE_KEY }), "tovu.site-assistant.transcript.v1.compare.vanilla");
      assert.equal(siteStorageKey({ key: TRANSCRIPT_STORAGE_KEY }, { root: null }), "tovu.site-assistant.transcript.v1");
    } finally {
      if (original) Object.defineProperty(globalThis, "document", original);
      else delete (globalThis as { document?: unknown }).document;
    }
  });

  it("a stored envelope at both caps (the largest this module ever wrote) still rehydrates", () => {
    const messages = Array.from({ length: 50 }, (_, i) => ({ ...message(String(i), i % 2 ? "assistant" : "user", "x".repeat(3_900)), events: [] }));
    const state = { open: true, messages };
    sessionStorage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(state));
    assert.ok(new TextEncoder().encode(JSON.stringify(state)).length <= 200_000);
    assert.deepEqual(loadSiteAssistantState(), state);
  });

  it("clearSiteAssistantState removes the real sessionStorage entry", () => {
    sessionStorage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify({ open: true, messages: [] }));
    clearSiteAssistantState();
    assert.equal(sessionStorage.getItem(TRANSCRIPT_STORAGE_KEY), null);
  });
});

/**
 * Guard test (Task 1, storage consolidation): asserts `sessionStorage` is named in exactly one file
 * under `apps/site-chat/src` — `session-store.ts` — plus this test file's own literal below (needed
 * to describe the rule). This is not pedantry: the whole point of collapsing two storage files into
 * one was the owner's explicit preference for a single place that touches `sessionStorage`, with
 * every other caller going through the bound wrappers (`loadSiteAssistantState`,
 * `saveSiteAssistantState`, `clearSiteAssistantState`).
 * A future author adding a second `sessionStorage` reference — even one that "just needs a quick
 * read" — silently recreates the two-key-schemes-that-can-drift problem this consolidation fixed.
 * Do not delete this as pedantic; it is the only thing enforcing that the encapsulation holds.
 */
function storageReferences(text: string): string[] {
  const sf = ts.createSourceFile("storage.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Set<string>();
  const names = new Set(["sessionStorage", "localStorage", "indexedDB"]);
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && names.has(node.text)) found.add(node.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && names.has(node.argumentExpression.text)) found.add(node.argumentExpression.text);
    if ((ts.isPropertyAccessExpression(node) && node.name.text === "cookie" && node.expression.getText(sf) === "document")
      || (ts.isElementAccessExpression(node) && node.expression.getText(sf) === "document" && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "cookie")) found.add("document.cookie");
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...found].sort();
}

it("the storage guard sees aliases and computed accesses, while ignoring comments", () => {
  assert.deepEqual(storageReferences(`// sessionStorage localStorage indexedDB document.cookie
const s = "sessionStorage";`), []);
  assert.deepEqual(storageReferences(`const s = window.sessionStorage; const l = window["localStorage"]; indexedDB.open("chat"); document.cookie = "chat=x";`), ["document.cookie", "indexedDB", "localStorage", "sessionStorage"]);
});

it("the storage guard recognizes computed document cookies without flagging other receivers or keys", () => {
  assert.deepEqual(storageReferences('document["cookie"] = "chat=active";'), ["document.cookie"]);
  assert.deepEqual(storageReferences('request.cookie; request["cookie"]; document["cookies"]; document[42]; document[key]; window["unrelated"];'), []);
});

describe("storage encapsulation guard", () => {
  it("only session-store.ts (and this guard) names sessionStorage under apps/site-chat/src", () => {
    const testFileUrl = import.meta.url;
    const testsDir = path.dirname(fileURLToPath(testFileUrl));
    const srcDir = path.resolve(testsDir, "..");
    const allowedFiles = new Set(["session-store.ts", path.join("__tests__", "session-store.test.ts")]);

    const offenders: string[] = [];
    function walk(dir: string): void {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        const relativePath = path.relative(srcDir, fullPath);
        if (entry.isDirectory()) {
          walk(fullPath);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (relativePath === path.join("__tests__", "session-store.test.ts")) continue;
        const contents = readFileSync(fullPath, "utf8");
        const refs = storageReferences(contents);
        const banned = refs.filter((ref) => ref !== "sessionStorage" || !allowedFiles.has(relativePath));
        if (banned.length) offenders.push(`${relativePath}: ${banned.join(", ")}`);
      }
    }
    walk(srcDir);

    assert.deepEqual(offenders, [], `storage access must stay session-only and encapsulated; found: ${offenders.join(", ")}`);
  });
});
