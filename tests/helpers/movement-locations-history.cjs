/* eslint-disable @typescript-eslint/no-require-imports -- Exact, test-only predecessor reconstruction. */
const fs=require('node:fs'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
exports.beforeMovementLocations=(name,data)=>{
 data=require('./location-type-history.cjs').beforeLocationType(name,data);
 const edit=JSON.parse(fs.readFileSync('tests/fixtures/movement-locations-before.json')).edits[name];if(!edit)return data;
 const hash=v=>createHash('sha256').update(v).digest('hex');assert.equal(data===null?null:hash(data),edit.afterSha256,name);
 const lines=data.toString().split(/(?<=\n)/);for(const d of [...edit.inverse].reverse())lines.splice(d.start,d.count,d.before);const out=Buffer.from(lines.join(''));assert.equal(hash(out),edit.beforeSha256,name);return out;
};
