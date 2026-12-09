import fs from 'node:fs';
import { dataPath } from './jsonStore.js';
import { paths } from './config.js';
import { randomUUID } from 'node:crypto';
export const uid = () => randomUUID().slice(0, 12);
export function read(guild) {
  const file = dataPath(`pg-business-${guild}.json`);
  const initial = { invoices: [], discounts: [], reviews: [], activity: [], discipline: [], leave: [], suggestions: [], partnerships: [], status: 'Open', panels: {} };
  return fs.existsSync(file) ? {...initial, ...JSON.parse(fs.readFileSync(file,'utf8'))} : initial;
}
export function change(guild, fn) {
  const data = read(guild); const result = fn(data);
  fs.mkdirSync(paths.dataDir,{recursive:true});
  const file = dataPath(`pg-business-${guild}.json`);
  fs.writeFileSync(file+'.tmp',JSON.stringify(data,null,2),{mode:0o600}); fs.renameSync(file+'.tmp',file); return result;
}
export function activity(i, action) { try { change(i.guildId,d=> { if (!d.activity.some(x=>x.interaction===i.id)) d.activity.push({interaction:i.id, user:i.user.id, channel:i.channelId, action, at:Date.now()}); }); } catch(e) { console.error('[PGStaffActivity]',e.message); } }
