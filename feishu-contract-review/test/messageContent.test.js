import test from 'node:test';
import assert from 'node:assert/strict';
import { getExplicitContractTitle, getDocLinkCandidates } from '../src/handlers/messageContent.js';

const linkMessage = (title) => ({ message_type: 'post', content: JSON.stringify({ zh_cn: { content: [[{ tag: 'a', text: title, href: 'https://example.feishu.cn/docx/Examplebd526534' }]] } }) });

test('an explicitly named contract link remains a failure-notification candidate before reading its body', () => {
  assert.equal(getExplicitContractTitle(linkMessage('采购合同')), '采购合同');
  assert.equal(getExplicitContractTitle(linkMessage('合作协议')), '合作协议');
  assert.equal(getDocLinkCandidates(linkMessage('采购合同')).length, 1);
});

test('ordinary and untitled cloud links do not trigger contract failure notices', () => {
  assert.equal(getExplicitContractTitle(linkMessage('项目复盘')), undefined);
  assert.equal(getExplicitContractTitle(linkMessage('')), undefined);
  assert.equal(getExplicitContractTitle({ message_type: 'text', content: JSON.stringify({ text: 'https://example.feishu.cn/docx/Examplebd526534' }) }), undefined);
});

test('contract files including legacy doc retain explicit failure handling', () => {
  for (const file_name of ['采购合同.pdf', '采购合同.docx', '采购合同.doc']) {
    assert.equal(getExplicitContractTitle({ message_type: 'file', content: JSON.stringify({ file_name, file_key: 'test-key' }) }), file_name);
  }
});
