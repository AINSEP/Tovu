/** A visitor's assistant can fill any Tovu form on the page; only the visitor can send it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderHtmlForm } from '@jini-ai/cms/forms/html-render';
import { publishVisitorPage } from '../visitor-publication.js';
import { EMPTY_VISITOR_TOOL_POLICY, parseVisitorToolPolicy, resolveVisitorToolChoice } from '../../../contracts/site-assistant/visitor-tools.js';

const form = renderHtmlForm({
  slug: 'contact', action: '/forms/contact/submit',
  hooks: { field: 'data-tovu-field', form: 'data-tovu-form', success: 'data-jini-form-success', error: 'data-tovu-form-error' },
  fields: [
    { id: 'name', label: 'Your name', type: 'text', required: true },
    { id: 'message', label: 'Message', type: 'textarea', required: false },
    { id: 'topic', label: 'Topic', type: 'select', required: false, options: [{ value: 'a', label: 'A' }] },
    { id: 'agree', label: 'Agree', type: 'checkbox', required: false },
  ],
});
const page = (body: string) => `<html><body>${body}<div id="tovu-site-assistant-root"></div></body></html>`;
const elementsOf = (html: string): { handle: string; action: string; label: string }[] =>
  JSON.parse(html.match(/<script type="application\/json" id="tovu-visitor-publication">(.*?)<\/script>/s)![1]!).elements;

test('a Tovu form publishes its fields, without any theme markup, and nothing that sends it', () => {
  const html = publishVisitorPage({ html: page(form), path: '/contact' });
  assert.deepEqual(elementsOf(html).map(({ handle, action, label }) => ({ handle, action, label })), [
    { handle: 'visitor-form_contact-agree', action: 'fill', label: 'Agree' },
    { handle: 'visitor-form_contact-message', action: 'fill', label: 'Message' },
    { handle: 'visitor-form_contact-name', action: 'fill', label: 'Your name' },
    { handle: 'visitor-form_contact-topic', action: 'select', label: 'Topic' },
  ]);
  assert.match(html, /<textarea [^>]*data-agent-element="visitor-form_contact-message"/);
  assert.doesNotMatch(html, /name="_hp"[^>]*data-agent-element/);
});

test('the same form placed twice keeps both copies addressable', () => {
  const handles = elementsOf(publishVisitorPage({ html: page(form + form) })).map(entry => entry.handle);
  assert.equal(handles.length, 8);
  assert.ok(handles.includes('visitor-form_contact-name'), "the first form exposes its name field");
  assert.ok(handles.includes('visitor-form_contact-2-name'), "the second form exposes a distinct name field");
});

test('a theme cannot publish the Send button of a Tovu form', () => {
  const themed = `<section data-visitor-scope>${form.replace('<button type="submit">',
    '<button type="submit" data-toolname="send" data-tooldescription="Send" data-tool-action="submit">')}</section>`;
  const actions = elementsOf(publishVisitorPage({ html: page(themed), path: '/contact' })).map(entry => entry.action);
  assert.equal(actions.includes('submit'), false);
  assert.equal(actions.length, 4);
});

test('radios and checkbox groups publish one handle per choice, so page.set_checked can reach each', () => {
  const choices = renderHtmlForm({
    slug: 'contact', action: '/forms/contact/submit',
    hooks: { field: 'data-tovu-field', form: 'data-tovu-form', success: 'data-jini-form-success', error: 'data-tovu-form-error' },
    fields: [
      { id: 'channel', label: 'Contact me by', type: 'radio', required: false, options: [{ value: 'email', label: 'Email' }, { value: 'phone', label: 'Phone' }] },
      { id: 'topics', label: 'Topics', type: 'checkbox-group', required: false, options: [{ value: 'news', label: 'News' }, { value: 'offers', label: 'Offers' }] },
    ],
  });
  const html = publishVisitorPage({ html: page(choices), path: '/contact' });
  assert.deepEqual(elementsOf(html).map(({ handle, action, label }) => ({ handle, action, label })), [
    { handle: 'visitor-form_contact-channel-email', action: 'fill', label: 'Contact me by: Email' },
    { handle: 'visitor-form_contact-channel-phone', action: 'fill', label: 'Contact me by: Phone' },
    { handle: 'visitor-form_contact-topics-news', action: 'fill', label: 'Topics: News' },
    { handle: 'visitor-form_contact-topics-offers', action: 'fill', label: 'Topics: Offers' },
  ]);
  assert.match(html, /<input [^>]*value="email"[^>]*data-agent-element="visitor-form_contact-channel-email"/);
});

test('form filling is on by default, and a saved Off stays off', () => {
  for (const toolId of ['page.find_elements', 'page.fill', 'page.select_option', 'page.set_checked']) {
    assert.equal(resolveVisitorToolChoice({ policy: EMPTY_VISITOR_TOOL_POLICY, toolId }).mode, 'auto', toolId);
  }
  assert.equal(resolveVisitorToolChoice({ policy: EMPTY_VISITOR_TOOL_POLICY, toolId: 'page.click' }).mode, 'off');
  const saved = parseVisitorToolPolicy({ value: { version: 1, tools: { 'page.fill': { mode: 'off' } } } });
  assert.equal(resolveVisitorToolChoice({ policy: saved, toolId: 'page.fill' }).mode, 'off');
});
