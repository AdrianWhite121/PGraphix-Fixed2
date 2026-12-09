import {workflow} from './pgWorkflow.js';import {opt} from './pgCommon.js';import {hasStaffRole} from './permissions.js';import {manager} from './pgCommon.js';
const w=workflow('pgleave','leave','leave request',[opt('until','End date YYYY-MM-DD')]);export const command=w.command;export async function run(i){if(!manager(i)&&!hasStaffRole(i.member))throw Error('Staff only.');return w.run(i);}
