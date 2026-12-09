import {read} from './pgStore.js';import {cmd,opt,user,reply,requireManager,rows,money} from './pgCommon.js';
export const command=cmd('pgcustomerhistory','View customer invoice history',opt('member','Customer',6));
export async function run(i){requireManager(i);const id=user(i);return reply(i,rows(read(i.guildId).invoices.filter(x=>x.user===id),x=>`${x.id} • ${money(x.cents)} • ${x.status}`));}
