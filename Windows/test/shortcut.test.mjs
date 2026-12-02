import assert from 'node:assert/strict';
import test from 'node:test';
import { addTaskMenuItem } from '../shortcut.cjs';

for (const available of ['Alt+Space', 'Ctrl+Alt+Space', null]) {
  test(`shortcut registration when ${available || 'neither key'} is available`, () => {
    const attempts = [];
    const compose = () => {};
    const item = addTaskMenuItem({
      register(key, callback) {
        assert.equal(callback, compose);
        attempts.push(key);
        return key === available;
      },
    }, compose);
    assert.deepEqual(attempts, available === 'Alt+Space' ? ['Alt+Space'] : ['Alt+Space', 'Ctrl+Alt+Space']);
    assert.equal(item.label, available ? 'Add a task   ' + available : 'Add a task');
    assert.equal(item.click, compose);
  });
}
