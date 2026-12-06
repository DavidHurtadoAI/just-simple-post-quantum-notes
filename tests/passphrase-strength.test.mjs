import assert from 'node:assert/strict';
import test from 'node:test';
import { estimatePassphraseStrength } from '../src/passphrase-strength.ts';

test('estimates strength beyond the length of a synthetic passphrase', () => {
  const weak = estimatePassphraseStrength('passwordpasswordpassword');
  const fair = estimatePassphraseStrength('ventana museo');
  const strong = estimatePassphraseStrength('albatross lantern gravel velvet orbit willow');
  assert.deepEqual([weak.bars, fair.bars, strong.bars], [1, 2, 3]);
  assert.deepEqual([weak.label, fair.label, strong.label], ['Weak', 'Fair', 'Strong']);
  assert.ok(weak.tip && fair.tip && strong.tip);
});
