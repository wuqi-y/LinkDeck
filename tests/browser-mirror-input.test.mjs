import test from 'node:test';
import assert from 'node:assert/strict';
import { mirrorInput,mirrorAction } from '../shared/browser-mirror.ts';

test('native picker commands carry only a source node and bounded plain values',()=>{
 assert.deepEqual(mirrorInput({documentId:'doc',sequence:1,action:{op:'form',nodeId:4,kind:'select',indices:[0,2]}}).action,{op:'form',nodeId:4,kind:'select',indices:[0,2]});
 assert.deepEqual(mirrorAction({op:'form',nodeId:5,kind:'input',value:'2026-12-08'}),{op:'form',nodeId:5,kind:'input',value:'2026-12-08'});
 for(const action of [{nodeId:0,kind:'input',value:'ok'},{nodeId:5,kind:'input',value:{}},{nodeId:4,kind:'select',indices:[1,1]},{nodeId:4,kind:'select',indices:[-1]},{nodeId:4,kind:'html',value:'<script>'}])assert.throws(()=>mirrorAction({op:'form',...action}));
});

import { mirrorEditCommands } from '../client/browser/mirror-controls.ts';
test('Mac and Windows editing shortcuts invoke one native edit command only on key down',()=>{
 const key={op:'key',kind:'keyDown',key:'a',code:'KeyA',keyCode:65,modifiers:4};
 assert.deepEqual(mirrorEditCommands(key),{commands:['selectAll']});
 assert.deepEqual(mirrorEditCommands({...key,modifiers:2}),{commands:['selectAll']});
 assert.deepEqual(mirrorEditCommands({...key,kind:'keyUp'}),{});
 assert.deepEqual(mirrorEditCommands({...key,modifiers:0}),{});
 assert.deepEqual(mirrorEditCommands({...key,modifiers:3}),{});
 assert.deepEqual(mirrorEditCommands({...key,key:'z',modifiers:12}),{commands:['redo']});
});
