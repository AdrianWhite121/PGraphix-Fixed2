import {read} from './pgStore.js';import {cmd,opt,user,reply,requireManager} from './pgCommon.js';
export const command=cmd('pgstaffactivity','View recorded ticket activity',opt('member','Employee',6));
export async function run(i){requireManager(i);const a=read(i.guildId).activity.filter(x=>x.user===user(i));return reply(i,`Claims: ${a.filter(x=>x.action==='claim').length}\nCompletions: ${a.filter(x=>x.action==='done').length}\nRecorded since installation.`);}
