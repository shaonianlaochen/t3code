import assert from 'node:assert/strict'
import * as C from '@t3tools/contracts'
import * as S from 'effect/Schema'
import * as E from 'effect/Effect'
import {clientModeCeiling,requireThreadScope} from './apps/server/src/mcp/McpInvocationContext.ts'
for(const [tool,payload] of Object.entries({
  Read:{threadId:'synthetic',afterPosition:-1,view:'activity'},
  Wait:{threadId:'synthetic',runId:'demo',untilOutput:true,untilDelegatedWorkSettled:true},
  Send:{threadId:'synthetic',message:'fixture',mode:'queue',clientRequestId:'fixed',outputSchema:{type:'object'}},
  Interrupt:{threadId:'synthetic',runId:'demo'}
})) {
 const decode=S.decodeUnknownSync(C['OrchestratorMcpThread'+tool+'Input'],{onExcessProperty:'error'})
 assert.deepEqual(decode(payload),payload)
 assert.throws(()=>decode({...payload,chargeTo:'somebody'}))
 console.log(tool,'accepted, foreign billing field rejected under strict decoding')
}
const ext={client:{sessionId:'s',label:'test',access:'approval-required'}}
const err=E.runSync(E.flip(requireThreadScope(ext,'delegate_task')))
assert.equal(err.code,'thread_credential_required')
assert.equal(E.runSync(requireThreadScope({thread:{threadId:'mock'}},'control')).thread.threadId,'mock')
console.log('external guard:',err.code,'internal fixture: accepted')
for(const [access,requested,expected] of [['approval-required','full-access','approval-required'],['auto','approval-required','approval-required'],['auto','auto','auto']]){
 const result=clientModeCeiling({access,narrowedTo:{runtimeMode:requested,interactionMode:'plan'}})
 assert.deepEqual(result,{runtimeMode:expected,interactionMode:'plan'})
 console.log(access,requested,'->',expected,'plan')
}
