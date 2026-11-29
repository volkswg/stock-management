/* eslint-disable @typescript-eslint/no-require-imports -- Exact test-only predecessor reconstruction. */
const fs=require('node:fs'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const responseFix=JSON.parse(fs.readFileSync('tests/fixtures/row-token-response-before.json')).edits;
const cleanup=JSON.parse(fs.readFileSync('tests/fixtures/unused-compatibility-before.json')).edits;
const hash=v=>createHash('sha256').update(v).digest('hex');
function restore(name,data,edit){
 if(!edit)return data;
 assert.equal(data===null?null:hash(data),edit.afterSha256,name);
 const lines=data===null?[]:data.toString().split(/(?<=\n)/);
 for(const d of [...edit.inverse].reverse())lines.splice(d.start,d.count,d.before);
 const out=Buffer.from(lines.join(''));assert.equal(hash(out),edit.beforeSha256,name);return out;
}
exports.beforeLocationType=(name,data)=>{
 const edit=JSON.parse(fs.readFileSync('tests/fixtures/location-type-before.json')).edits[name];
 data=restore(name,data,responseFix[name]);
 return restore(name,restore(name,data,cleanup[name]),edit);
};
