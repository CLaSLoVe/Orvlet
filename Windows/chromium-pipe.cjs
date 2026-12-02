// Private child-process pipes. The browser opens no debugging listener.
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

class ChromiumPipe extends EventEmitter {
  constructor(executable, args) {
    super();
    this.setMaxListeners(0); // Each open source subscribes until its Chromium target closes.
    this.next = 0;
    this.pending = new Map();
    this.fragments = [];
    this.child = spawn(executable, args, { windowsHide: true, stdio: ['ignore','ignore','ignore','pipe','pipe'] });
    this.exited = new Promise(resolve => this.child.once('close', resolve));
    this.child.once('error', error => this.end(error));
    this.child.once('exit', () => this.end(new Error('The Orvlet browser closed.')));
    this.child.stdio[3].on('error', error => this.end(error));
    this.child.stdio[4].on('data', chunk => this.receive(chunk));
    this.child.stdio[4].on('error', error => this.end(error));
  }

  receive(chunk) {
    let start = 0, end;
    while ((end = chunk.indexOf(0, start)) >= 0) {
      this.fragments.push(chunk.subarray(start, end));
      const frame = Buffer.concat(this.fragments);
      this.fragments = [];
      start = end + 1;
      let message;
      try { message = JSON.parse(frame.toString()); }
      catch { this.end(new Error('Unreadable response from the Orvlet browser.')); this.child.kill(); return; }
      if (!message.id) { this.emit('notification',message); continue; }
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    }
    if (start < chunk.length) this.fragments.push(chunk.subarray(start));
  }

  end(error) {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(error); }
    this.pending.clear();
    this.emit('closed');
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('The Orvlet browser is closed.'));
    const id = ++this.next;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The Orvlet browser did not respond to ' + method + '.'));
      }, 20000);
      this.pending.set(id,{ resolve,reject,timer });
      this.child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  async stop() {
    if (!this.closed) {
      const force = setTimeout(() => this.child.kill(), 8000);
      try { await this.send('Browser.close').catch(() => {}); await this.exited; }
      finally { clearTimeout(force); }
    }
  }
}
module.exports = { ChromiumPipe };
