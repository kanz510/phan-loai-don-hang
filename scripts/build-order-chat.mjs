import {readFileSync,writeFileSync} from 'node:fs';

const directory=new URL('../supabase/functions/order-chat/',import.meta.url);
const core=readFileSync(new URL('core.mjs',directory),'utf8');
const entry='// @ts-nocheck\n// Generated from core.mjs; deploy this single file via Supabase Dashboard.\n'+core+'\nDeno.serve(createHandler({env:(name: string)=>Deno.env.get(name)}));\n';
writeFileSync(new URL('index.ts',directory),entry);
console.log('Generated order-chat/index.ts from core.mjs.');
