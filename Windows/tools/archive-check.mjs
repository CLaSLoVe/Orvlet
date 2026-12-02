import assert from 'node:assert/strict';

async function archive(page, id) {
  const row = page.locator('#tasks > li[data-id="' + id + '"]');
  await row.locator('.row-open').press('Shift+F10');
  await page.getByRole('menuitem', {name:'Archive task'}).click();
  await row.waitFor({state:'detached'});
}

export async function archiveBeforeRestart(page, submit, continueTask) {
  await submit('Note: Ceramic cup');
  const saved = await page.evaluate(() => window.orvlet.load());
  const note = saved.find(task => task.kind === 'note' && task.text === 'Ceramic cup');
  assert.ok(note);
  await continueTask(note.id,'Remember to use the small saucer.');
  await archive(page,note.id);
  return note;
}

export async function checkArchiveAfterRestart(page, note, submit, screenshot) {
  const row = page.locator('#tasks > li[data-id="' + note.id + '"]');
  assert.equal(await row.count(),0);
  await page.locator('#settings-open').click();
  await page.getByRole('tab',{name:'Data'}).click();
  await page.locator('#archive-settings > summary').click();
  const restore = page.getByRole('button',{name:'Restore Ceramic cup',exact:true});
  await restore.waitFor();
  await screenshot('settings-archive');
  await restore.click();
  await row.waitFor();
  const result = await page.evaluate(async id => ({
    task:(await window.orvlet.load()).find(card => card.id === id),
    history:(await window.orvlet.taskHistory(id)).map(turn => turn.text),
  }),note.id);
  assert.deepEqual(result.task,note);
  assert.ok(result.history.includes('Remember to use the small saucer.'));
  await archive(page,note.id);
  await submit('请把之前归档的 Ceramic cup 任务找回来');
  await row.waitFor();
  await archive(page,note.id);
}
