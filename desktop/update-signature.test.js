'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decideSignature, THUMBPRINT } = require('./update-signature');

test('our certificate, trusted or not by this PC, is accepted', () => {
  assert.equal(decideSignature('0x00000000', THUMBPRINT), null);
  assert.equal(decideSignature('0x800B0109', THUMBPRINT.toLowerCase()), null);
});
test('unsigned, altered, expired, another signer or no answer are refused', () => {
  for (const [code, t] of [['0x800B0100', ''], ['0x80096010', THUMBPRINT], ['0x800B0101', THUMBPRINT], ['0x00000000', 'AB'], ['0x800B0109', ''], ['', THUMBPRINT], [undefined, undefined]]) {
    assert.equal(typeof decideSignature(code, t), 'string');
  }
});
