// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Helper of the live tests (no tests here): reads the channel lists of a FRITZ!Box with plain
// HTTP GETs, following a plan of core.planLists() the way the engine is meant to.
const http = require('node:http');

const BOX = process.env.FRITZ_BOX || '192.168.178.1';

function get(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: timeoutMs }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('timeout: ' + url)));
    request.on('error', reject);
  });
}

// Returns { lists: { tv|hd|sd|radio: entries or null }, log: [lines] }.
async function loadLists(core, plan) {
  const lists = {};
  const log = [];
  for (const step of plan.steps) {
    const answer = await get(step.url, plan.requestTimeoutMs);
    log.push(step.url + ' → ' + answer.status);
    if (answer.status === 200) {
      lists[step.list] = core.parseM3u(answer.body);
    } else if (answer.status === 404) {
      for (const fallback of step.on404) {
        const other = await get(fallback.url, plan.requestTimeoutMs);
        log.push('  404 fallback ' + fallback.url + ' → ' + other.status);
        lists[fallback.list] = other.status === 200 ? core.parseM3u(other.body) : null;
      }
      if (!step.on404.length) lists[step.list] = null;
    } else {
      throw new Error('BOX_UNREACHABLE: ' + step.url + ' answered ' + answer.status);
    }
  }
  // the HD list tells HD from SD channels in the combined list; optional
  if (plan.hint && lists.tv) {
    try {
      const hint = await get(plan.hint.url, plan.requestTimeoutMs);
      log.push('hint ' + plan.hint.url + ' → ' + hint.status);
      if (hint.status === 200) lists[plan.hint.list] = core.parseM3u(hint.body);
    } catch (e) {
      log.push('hint failed: ' + e.message);
    }
  }
  return { lists, log };
}

module.exports = { BOX, get, loadLists };
