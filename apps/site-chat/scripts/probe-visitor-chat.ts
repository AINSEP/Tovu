import process from 'node:process';
import { probeVisitorChat } from '../src/visitor-chat-probe.js';

const origin = process.argv[2];
if (!origin || process.argv.length !== 3) {
  process.stderr.write('Usage: node --import tsx scripts/probe-visitor-chat.ts https://your-site.example\nOptional: TOVU_CHAT_PROBE_PROMPT supplies the single visitor prompt. This sends one real provider turn.\n');
  process.exitCode = 2;
} else {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  try {
    const evidence = await probeVisitorChat({ origin, prompt: process.env.TOVU_CHAT_PROBE_PROMPT ?? 'List the latest posts on this site.' }, { signal: controller.signal });
    process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
    process.exitCode = evidence.outcome === 'succeeded' ? 0 : 1;
  } catch {
    // URLs and thrown causes can contain credentials; the CLI never prints either.
    process.stderr.write('Visitor probe could not start. Supply an HTTP(S) origin without credentials, path, query or fragment and a nonempty prompt.\n');
    process.exitCode = 2;
  } finally {
    process.removeListener('SIGINT', stop);
  }
}
