import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAuditChainHash,
  csvSafeCell,
  exportAuditCsv,
  exportAuditJson,
} from '../netlify/lib/audit-export.mts';

test('csvSafeCell neutralizes formula-injection prefixes and scrubs secrets/PII', () => {
  assert.equal(csvSafeCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(csvSafeCell('+1+1'), `"'+1+1"`);
  assert.equal(csvSafeCell('-1+1'), `"'-1+1"`);
  assert.equal(csvSafeCell('@SUM(A1:A2)'), `"'@SUM(A1:A2)"`);
  assert.equal(csvSafeCell('alice@example.com sk_live_1234567890abcdef'), `"[REDACTED_EMAIL] [REDACTED_STRIPE_KEY]"`);
});

test('exportAuditJson and exportAuditCsv embed deterministic SHA-256 chain headHash and scrub PII', () => {
  const entries = [
    {
      timestamp: '2026-12-29T10:00:00Z',
      actor: 'admin@example.com',
      action: 'licence-withdraw',
      target: 'L-123',
      detail: '=HYPERLINK("http://evil.com") Bearer secret_tok_123',
    },
    {
      timestamp: '2026-12-29T10:05:00Z',
      actor: 'device-1',
      action: 'key-rotate',
      target: 'keys/hvr-auth',
      detail: 'hnmo_session=abc12345',
    },
  ];

  const jsonOut = exportAuditJson(entries);
  assert.equal(jsonOut.count, 2);
  assert.match(jsonOut.headHash, /^[0-9a-f]{64}$/);
  assert.equal(jsonOut.headHash, computeAuditChainHash(entries));
  assert.notEqual(jsonOut.headHash, computeAuditChainHash([entries[0]]));

  const csvOut = exportAuditCsv(entries);
  assert.equal(csvOut.startsWith(`# headHash=${jsonOut.headHash}\ntimestamp,actor,action,target,detail\n`), true);
  assert.equal(csvOut.includes('admin@example.com'), false);
  assert.equal(csvOut.includes('secret_tok_123'), false);
  assert.equal(csvOut.includes('abc12345'), false);
  assert.equal(csvOut.includes(`"'=HYPERLINK`), true);
});
