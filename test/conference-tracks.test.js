const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const data=require('../conference-tracks.json');
const {renderTracks,validateTracks}=require('../scripts/render-tracks');

test('catalogue has 16 ordered tracks, two chemistry tracks and one Indian indigenous-systems track',()=>{
 validateTracks();assert.equal(data.tracks.length,16);
 assert.equal(data.tracks.filter(t=>t.category==='chemistry').length,2);
 assert.equal(data.tracks.filter(t=>t.category==='indigenous').length,1);
 assert.equal(data.tracks.filter(t=>t.category==='cns').length,3);
});
test('every track submission link has an exactly matching abstract select option',()=>{
 const html=renderTracks(fs.readFileSync(require.resolve('../index.html'),'utf8'));
 const links=[...html.matchAll(/data-track="([^\"]+)"/g)].map(m=>m[1]);
 const start=html.indexOf('id="absCategory"');const end=html.indexOf('</select>',start);
 const options=[...html.slice(start,end).matchAll(/<option value="([^\"]+)"/g)].map(m=>m[1]);
 assert.equal(links.length,16);assert.equal(options.length,16);
 assert.deepEqual([...links].sort(),[...options].sort());
 assert.equal(new Set(links).size,16);
});
test('category filters display the correct tracks and abstract links preselect the chosen track',()=>{
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 const start=html.indexOf('function filterTracks('),end=html.indexOf('// 4. SCHEDULE',start);
 const cards=data.tracks.map(t=>({style:{},getAttribute:()=>t.category}));
 const select={value:''};let scrolled=false;
 const context={document:{querySelectorAll:selector=>selector==='.track-card'?cards:[],getElementById:id=>id==='absCategory'?select:{scrollIntoView(){scrolled=true;}}}};
 vm.runInNewContext(html.slice(start,end),context);
 const button={classList:{add(){}}};
 context.filterTracks('chemistry',button);assert.equal(cards.filter(c=>c.style.display==='flex').length,2);
 context.filterTracks('cns',button);assert.equal(cards.filter(c=>c.style.display==='flex').length,3);
 context.filterTracks('others',button);assert.equal(cards.filter(c=>c.style.display==='flex').length,6);
 assert.ok(!html.includes("filterTracks('all'"));
 assert.ok(html.includes('class="track-filter-btn active" onclick="filterTracks(\'cns\', this)"'));
 assert.equal((html.match(/class="track-card" data-category="cns">/g)||[]).length,3);
 assert.equal((html.match(/class="track-card" data-category="[^"]+" style="display:none"/g)||[]).length,13);
 for(const {id} of data.categories){
  context.filterTracks(id,button);
  assert.deepEqual(cards.map(c=>c.style.display==='flex'),data.tracks.map(t=>t.category===id));
 }
 const track=`Track 16: ${data.tracks[15].title}`;context.openAbstractWithTrack(track);assert.equal(select.value,track);assert.equal(scrolled,true);
});

test('brochure refresh updates the track list without changing fees or contact details',()=>{
 const {renderBrochure}=require('../scripts/render-tracks');
 const text='Intro\nTrack 01: Retired topic\nOld description\n\nFEES: INR 3500\nCONTACT: secretariat@example.test';
 const updated=renderBrochure(text);
 assert.equal((updated.match(/Track \d{2}:/g)||[]).length,16);
 assert.ok(!updated.includes('Retired topic'));
 assert.ok(updated.endsWith('FEES: INR 3500\nCONTACT: secretariat@example.test'));
});
