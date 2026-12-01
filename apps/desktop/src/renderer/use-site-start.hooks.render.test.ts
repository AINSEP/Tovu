import { renderHook } from './dom-hook-harness.js';
/**
 * @file `useSiteStart` rendered from its real module under jsdom with the bridge lookup injected.
 * Moved from `App.hooks.render.test.ts` with the split; the plain functions beside it are tested in
 * `use-site-start.hooks.test.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import type { SiteRecord } from '../contracts/project.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import { deferred, site } from './app-hooks.test-support.js';
import { useSiteStart } from './use-site-start.hooks.js';

test('Start without a desktop connection never shows Starting, including before the promise settles', async (t) => {
  const rendered: boolean[] = [];
  const hook = renderHook({ t, useHook: () => {
    const value = useSiteStart({ project: site('a') }, { getBridge: () => undefined });
    rendered.push(value.starting);
    return value;
  } });
  let started!: Promise<boolean>;
  act(() => { started = hook.current().start(); });
  assert.equal(hook.current().starting, false, 'no attempt was made');
  assert.equal(await act(() => started), false);
  assert.equal(rendered.includes(true), false);
  assert.equal(hook.current().error, 'Tovu desktop connection required to start a website.');
});

test("useSiteStart: success hands main's record on and resolves true; a missing bridge or a rejection resolves false with a reason", async (t) => {
  const applied: SiteRecord[] = [];
  const running = site('a', { status: 'running', port: 4321 });
  const pending = deferred<SiteRecord>();
  let getBridge: () => Pick<RunnerInventoryBridge, 'startSite'> | undefined = () => ({ startSite: () => pending.promise });
  const hook = renderHook({ t, useHook: () => useSiteStart({ project: site('a') }, { onSiteUpdated: (record) => applied.push(record), getBridge }) });
  let started!: Promise<boolean>;
  act(() => { started = hook.current().start(); });
  assert.equal(hook.current().starting, true);
  pending.resolve(running);
  assert.equal(await act(() => started), true);
  assert.deepEqual(applied, [running]);
  assert.equal(hook.current().starting, false);

  getBridge = () => undefined;
  hook.rerender();
  assert.equal(await act(() => hook.current().start()), false);
  assert.equal(hook.current().error, 'Tovu desktop connection required to start a website.');

  getBridge = () => ({ startSite: () => Promise.reject(new Error('port 4321 is taken')) });
  const quiet = renderHook({ t, useHook: () => useSiteStart({ project: site('b') }, { getBridge }) });
  assert.equal(await act(() => quiet.current().start()), false);
  assert.equal(quiet.current().error, 'port 4321 is taken');
  assert.equal(quiet.current().starting, false);
  assert.equal(applied.length, 1);
});

test('useSiteStart: a retry clears the previous error, and a success without onSiteUpdated still resolves true', async (t) => {
  const outcomes = [() => Promise.reject(new Error('port 4321 is taken')), () => Promise.resolve(site('a', { status: 'running' }))];
  const ids: string[] = [];
  const getBridge = () => ({ startSite: ({ id }: { id: string }, _options = {}) => { ids.push(id); return outcomes.shift()!(); } });
  const hook = renderHook({ t, useHook: () => useSiteStart({ project: site('/sites/a') }, { getBridge }) });
  assert.equal(await act(() => hook.current().start()), false);
  assert.equal(hook.current().error, 'port 4321 is taken');
  assert.equal(await act(() => hook.current().start()), true);
  assert.deepEqual([hook.current().error, hook.current().starting], [null, false]);
  assert.deepEqual(ids, ['/sites/a', '/sites/a'], "the start is for this panel's own project");
});
