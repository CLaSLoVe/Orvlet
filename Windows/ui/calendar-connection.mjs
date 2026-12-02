import { button, errorText, field, node } from './elements.mjs';

export function calendarConnection(container) {
  const details = node('details'), summary = node('summary', 'subtle-button', 'Microsoft Calendar');
  const panel = node('div', 'fields');
  const client = field('Public application client ID', 'calendarClientId', '');
  const status = node('p', 'message');
  status.setAttribute('role', 'status');
  const actions = node('div', 'actions');
  const signIn = button('Connect calendar', 'secondary', async () => {
    signIn.disabled = true;
    try {
      const { verificationUri, userCode } = await window.orvlet.connectCalendar(client.lastChild.value.trim());
      status.textContent = 'Open ' + verificationUri + ' and enter ' + userCode + ' to connect your calendar.';
      disconnect.textContent = 'Cancel sign-in';
      disconnect.hidden = false;
      await window.orvlet.finishCalendarLogin();
      await refresh();
    } catch (error) { status.textContent = errorText(error); }
    finally { signIn.disabled = false; }
  });
  const disconnect = button('Disconnect', 'subtle-button', async () => {
    try { await window.orvlet.disconnectCalendar(); await refresh(); }
    catch (error) { status.textContent = errorText(error); }
  });
  async function refresh() {
    const saved = await window.orvlet.calendarAccount();
    client.lastChild.value = saved.clientId;
    signIn.hidden = saved.connected;
    client.hidden = saved.connected;
    disconnect.hidden = !saved.connected;
    disconnect.textContent = 'Disconnect';
    status.textContent = saved.connected ? 'Connected to Microsoft Calendar.' : '';
  }
  details.addEventListener('toggle', () => {
    if (details.open && !signIn.disabled) refresh().catch(error => { status.textContent = errorText(error); });
  });
  disconnect.hidden = true;
  actions.append(signIn, disconnect);
  panel.append(client, actions, status);
  details.append(summary, panel);
  container.append(details);
}
