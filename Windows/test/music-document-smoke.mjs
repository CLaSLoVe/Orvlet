import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function checkMusicDocuments({app,page,profile,saved,taskRow,report}) {
  async function savedTask(match,description) {
    const deadline=Date.now()+15000;
    do {
      const task=(await saved()).find(match);
      if(task) return task;
      await new Promise(resolve=>setTimeout(resolve,50));
    } while(Date.now()<deadline);
    throw Error('The app did not save '+description+'.');
  }
  async function choose(file) {
    await app.evaluate(({dialog,app},{file,profile})=>{
      if(app.getPath('userData')!==profile)throw Error('Expected an isolated test profile.');
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{dialog.showOpenDialog=original;return {canceled:false,filePaths:[file]};};
    },{file,profile});
  }
  const rail=app.windows().find(p=>p.url().endsWith('/ui/capsule.html'));
  async function shelf() {
    if(await page.evaluate(()=>document.body.dataset.shell)!=='shelf') await rail.getByRole('button',{name:'All tasks'}).click();
    await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  }
  async function compose() {
    if(await page.locator('#request').isVisible()) return page;
    await rail.getByRole('button',{name:'Ask Orvlet'}).click();
    const deadline=Date.now()+5000;
    do {
      for(const win of app.windows()) if(await win.locator('#request').isVisible().catch(()=>false)) return win;
      await new Promise(resolve=>setTimeout(resolve,40));
    } while(Date.now()<deadline);
    throw Error('The command field did not open.');
  }
  const audioPath=path.join(profile,'Listening fixture.wav'), wav=Buffer.alloc(44+60*16000);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  await fs.writeFile(audioPath,wav);
  const firstCommand=await compose();await choose(audioPath);await firstCommand.locator('#choose-audio').click();
  const task=await savedTask(t=>t.title==='Listening fixture','the selected track');
  await shelf();
  await page.getByText('Listening fixture',{exact:true}).first().waitFor();
  const row=taskRow(task.id);
  if(!(await row.locator('.music-player').isVisible()))await row.locator('.row-open').click();
  const panel=row.locator('.music-player');
  if(await page.evaluate(()=>window.orvletPreferences.taskStartPolicy==='interfaceFirst')) {
    await panel.getByRole('button',{name:'Play',exact:true}).click();
  }
  await panel.getByRole('button',{name:'Pause',exact:true}).waitFor();
  await panel.getByRole('slider',{name:'Playback position'}).press('ArrowRight');
  await panel.getByRole('slider',{name:'Playback position'}).press('Home');
  await panel.getByRole('button',{name:'Volume',exact:true}).click();
  await panel.getByRole('button',{name:'Mute',exact:true}).click();
  await panel.getByRole('button',{name:'Unmute',exact:true}).waitFor();
  await panel.getByRole('button',{name:'Repeat one'}).click();
  await page.waitForFunction(()=>document.querySelector('.music-player [aria-label="Repeat one"]')?.getAttribute('aria-pressed')==='true');
  await panel.getByRole('button',{name:'Volume',exact:true}).click();
  assert.equal(await panel.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
  await panel.screenshot({path:path.join(report,'music-controls.png')});
  await panel.getByRole('button',{name:'Open source',exact:true}).click();
  const player=app.windows().find(win=>win.url().endsWith('/source/player.html'));
  await player.getByRole('heading',{name:task.title,exact:true}).waitFor();
  assert.ok(await player.locator('audio').evaluate(audio=>!audio.paused && audio.loop && audio.muted));
  await player.screenshot({path:path.join(report,'source-local-audio.png')});
  await player.getByRole('button',{name:'Show card'}).click();
  await page.waitForFunction(id=>document.body.dataset.shell==='detail' &&
    document.querySelector('.task[data-capsule-detail]')?.dataset.id===id,task.id);
  assert.ok(await player.locator('audio').evaluate(audio=>!audio.paused));
  await panel.getByRole('button',{name:'Open source',exact:true}).click();
  await player.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  const textFile=path.join(profile,'Fixture.txt');
  await fs.writeFile(textFile,'local-only-document-marker');
  const command=await compose();await choose(textFile);
  await command.locator('#request').fill('Write fixture-result.json from this attachment');
  await command.locator('#attach-files').click();
  const prompt=await command.locator('#request').inputValue();
  assert.match(prompt,/\[file-/);assert.ok(!prompt.includes('local-only-document-marker'));
  await command.locator('#request').press('Enter').catch(e=>{if(!command.isClosed()) throw e;});
  const doc=await savedTask(t=>t.kind==='document' && t.filename==='fixture-result.json','the generated document');
  await shelf();
  assert.equal(doc.workFile.preview,'["local-only-document-marker"]');
  const opened=app.waitForEvent('window',{timeout:8000});
  await taskRow(doc.id).locator('.row-open').dblclick();
  const viewer=await opened;
  await viewer.waitForURL('**/source/record.html');
  await viewer.getByText('["local-only-document-marker"]',{exact:true}).waitFor();
  await viewer.screenshot({path:path.join(report,'source-local-document.png')});
  await viewer.getByRole('button',{name:'Show card'}).click();
  await page.waitForFunction(id=>document.body.dataset.shell==='detail' &&
    document.querySelector('.task[data-capsule-detail]')?.dataset.id===id,doc.id);
  await shelf();
  await taskRow(doc.id).locator('.row-open').dblclick();
  await viewer.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.waitForFunction(()=>document.body.dataset.shell==='shelf');
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.isVisible())),false);
  return 'Open the original track and document, return to their cards and task list, and keep the player advancing in the same window';
}
