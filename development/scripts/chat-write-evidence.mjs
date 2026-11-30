/**
 * Tovu's disposable long-turn probe. SQLite records only scalar UTF-8 lengths in TEMP tables.
 * Observing actual row updates also works with published ledgers that accept no-op checkpoints
 * or splice event deltas. Logical projection bytes are NOT JS allocation or physical I/O bytes.
 * These helpers have no imports because their source also runs inside the server inspector.
 */
function installChatWriteTables({ db, messageId }, _optional = {}) {
  db.exec(`CREATE TEMP TABLE memory_profile_target (message_id TEXT NOT NULL);
    CREATE TEMP TABLE memory_profile_writes (
      sequence INTEGER PRIMARY KEY, phase TEXT NOT NULL, contentBytes INTEGER NOT NULL, eventsBytes INTEGER NOT NULL
    );
    CREATE TEMP TRIGGER memory_profile_write
    AFTER UPDATE OF content, events_json, run_status ON main.ai_chat_messages
    WHEN NEW.id = (SELECT message_id FROM memory_profile_target)
    BEGIN
      INSERT INTO memory_profile_writes (phase, contentBytes, eventsBytes)
      VALUES (CASE WHEN NEW.run_status IN ('queued', 'running') THEN 'checkpoint' ELSE 'settlement' END,
        coalesce(length(CAST(NEW.content AS BLOB)), 0), coalesce(length(CAST(NEW.events_json AS BLOB)), 0));
    END;`);
  db.prepare("INSERT INTO memory_profile_target VALUES (?)").run(messageId);
}

function sumChatWriteBytes({ rows }, _optional = {}) {
  return rows.reduce((total, row) => ({ writes: total.writes + 1,
    contentBytes: total.contentBytes + row.contentBytes, eventsBytes: total.eventsBytes + row.eventsBytes,
    projectionBytes: total.projectionBytes + row.projectionBytes,
  }), { writes: 0, contentBytes: 0, eventsBytes: 0, projectionBytes: 0 });
}

function summarizeChatWrites({ observations, saved }, _optional = {}) {
  const checkpoint = sumChatWriteBytes({ rows: observations.filter(row => row.phase === "checkpoint") });
  const settlement = sumChatWriteBytes({ rows: observations.filter(row => row.phase === "settlement") });
  const total = sumChatWriteBytes({ rows: observations });
  const final = saved ? { ...saved, projectionBytes: saved.contentBytes + saved.eventsBytes } : null;
  const ratio = ({ bytes, denominator }, _options = {}) => denominator > 0 ? bytes / denominator : null;
  return { complete: final !== null && observations.every(row => row.memory !== null),
    unit: "utf8-bytes", basis: "logical-persisted-projection", checkpoint, settlement, total, final,
    amplification: {
      checkpointProjection: ratio({ bytes: checkpoint.projectionBytes, denominator: final?.projectionBytes }),
      allProjection: ratio({ bytes: total.projectionBytes, denominator: final?.projectionBytes }),
      checkpointEvents: ratio({ bytes: checkpoint.eventsBytes, denominator: final?.eventsBytes }),
      allEvents: ratio({ bytes: total.eventsBytes, denominator: final?.eventsBytes }),
    }, observations };
}

/**
 * Install only on the workload's disposable SQLite connection, never a real site's chat.db.
 * SQL BLOB lengths count non-ASCII and embedded NUL correctly without transferring payloads to JS.
 * @complexity O(projection bytes) native length reads per update; O(writes) retained scalars.
 */
export function createChatWriteProbe({ db, messageId }, { now = Date.now } = {}) {
  installChatWriteTables({ db, messageId });
  const pending = db.prepare(`SELECT sequence, phase, contentBytes, eventsBytes,
    contentBytes + eventsBytes AS projectionBytes FROM memory_profile_writes WHERE sequence > ? ORDER BY sequence`);
  const transcript = db.prepare(`SELECT coalesce(length(CAST(content AS BLOB)), 0) AS contentBytes,
    coalesce(length(CAST(events_json AS BLOB)), 0) AS eventsBytes FROM ai_chat_messages WHERE id = ?`);
  let observations = [];
  let startedAt = now();
  let sequence = 0;
  return {
    reset(_required, _optional = {}) {
      db.exec("DELETE FROM memory_profile_writes");
      observations = [];
      sequence = 0;
      startedAt = now();
    },
    observe({ memory }, _optional = {}) {
      const elapsedMs = now() - startedAt;
      for (const row of pending.all(sequence)) {
        observations.push({ ...row, elapsedMs, memory: { rss: memory.rss, heapUsed: memory.heapUsed } });
        sequence = row.sequence;
      }
    },
    finish(_required, _optional = {}) {
      // Keep unobserved committed writes as incomplete evidence rather than silently dropping bytes.
      const unobserved = pending.all(sequence).map(row => ({ ...row, elapsedMs: null, memory: null }));
      return summarizeChatWrites({ observations: [...observations, ...unobserved], saved: transcript.get(messageId) });
    },
  };
}

/** Real ledger writes, with counters and natural samples; no recovery since no attempt is dispatched. */
export function createChatMeasuredLedger({ ledger, statistics, sample, probe }, _optional = {}) {
  async function persist({ operation, required, optional }, _options = {}) {
    try {
      const written = await ledger[operation](required, optional);
      if (operation === "checkpoint" && written) statistics.checkpoints += 1;
      if (!written) statistics.writeFailures += 1;
      return written;
    } catch (error) { statistics.writeFailures += 1; throw error; }
    finally { probe.observe({ memory: sample() }); }
  }
  return { ...ledger, durable: undefined,
    checkpoint: (required, optional) => persist({ operation: "checkpoint", required, optional }),
    settle: (required, optional) => persist({ operation: "settle", required, optional }),
  };
}

export const chatWriteProbeHelpers = [installChatWriteTables, sumChatWriteBytes, summarizeChatWrites, createChatWriteProbe, createChatMeasuredLedger];
