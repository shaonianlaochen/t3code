import schema from './apps/server/src/mcp/toolkits/project/launch.ts'
import assert from 'node:assert/strict'
import * as S from 'effect/Schema'
const decode=S.decodeUnknownSync(schema,{onExcessProperty:'error'})
const launch={title:'fixture',projectId:'sandbox',modelSelection:{instanceId:'dummy',model:'fixture'},message:'read fixture',runtimeMode:'approval-required',interactionMode:'plan',clientRequestId:'r1',outputSchema:{type:'object',required:['evidence'],properties:{evidence:{type:'string'}}}}
assert.deepEqual(decode(launch),launch)
for(const change of [{chargeTo:'other'},{title:''},{runtimeMode:'admin'}]) assert.throws(()=>decode({...launch,...change}))
console.log('launch schema accepted project + title + message + modes + outputSchema + key; rejected chargeTo/blank title/admin under strict decoding')
