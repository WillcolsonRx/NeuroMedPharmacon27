'use strict';

const headers = ['S. No.', 'Name of Participant', 'Affiliated Department & Institute (Full Address)', 'Email ID', 'Contact No.', 'Registration Status'];
const title = 'NeuroMet Pharmacon 2027 — List of Registered Participants';
const navy = '10243B';
function clean(value) {
  return String(value ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').trim();
}
function participant(row, number) {
  return [number, clean(row.full_name), clean(row.affiliation), clean(row.email), clean(row.phone), 'Registered'];
}

async function allParticipants(rpc) {
  const rows = [], seen = new Set();
  const changed = () => Object.assign(new Error('Registrations changed during export. Refresh and try again.'), {status:409});
  let total;
  for (let page=0; ; page++) {
    const result = await rpc('secretariat_records', {p_table:'registrations',p_page:page,p_limit:50,p_status:null});
    total ??= Number(result.total);
    if (!Number.isSafeInteger(total) || Number(result.total)!==total || !Array.isArray(result.rows)) throw changed();
    for (const record of result.rows) {
      if (record.id == null || seen.has(record.id)) throw changed();
      seen.add(record.id);
      rows.push(participant(record,rows.length+1));
    }
    if (rows.length===total) return rows;
    if (!result.rows.length || rows.length>total) throw changed();
  }
}

async function excel(rows, subtitle) {
  const Excel = require('exceljs');
  const book = new Excel.Workbook();
  const sheet = book.addWorksheet('Participants', {
    views:[{state:'frozen',ySplit:3}],
    pageSetup:{orientation:'landscape',paperSize:9,fitToPage:true,fitToWidth:1,fitToHeight:0,printTitlesRow:'1:3'}
  });
  [9,30,52,37,21,21].forEach((width,i)=>{sheet.getColumn(i+1).width=width;});
  for (const text of [title, subtitle]) {
    const row = sheet.addRow([text]);
    sheet.mergeCells(row.number,1,row.number,6);
    row.height = 25;
    row.getCell(1).font = {bold:true,size:row.number===1?15:11,color:{argb:'FF'+navy}};
    row.getCell(1).alignment = {horizontal:'center',vertical:'middle'};
  }
  const edge = {style:'thin',color:{argb:'FFB9C6D2'}};
  for (const values of [headers,...rows]) {
    const row = sheet.addRow(values);
    const heading = row.number===3;
    row.eachCell((cell,i)=>{
      cell.font={name:'Calibri',size:11,bold:heading||i===1,color:{argb:heading?'FFFFFFFF':'FF'+navy}};
      cell.alignment={wrapText:true,vertical:'middle',horizontal:heading||i===1?'center':'left'};
      cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:heading?'FF'+navy:row.number%2?'FFF0F5FA':'FFFFFFFF'}};
      cell.border={top:edge,left:edge,right:edge,bottom:edge};
      if(i>1)cell.numFmt='@';
    });
    if(heading)row.height=42;
  }
  sheet.autoFilter='A3:F'+sheet.rowCount;
  return book.xlsx.writeBuffer();
}

async function word(rows, subtitle) {
  const {Document,Packer,Paragraph,TextRun,Table,TableRow,TableCell,WidthType,TableLayoutType,PageOrientation} = require('docx');
  const widths=[760,2650,4480,3290,1820,1840];
  const paragraph=(text,size)=>new Paragraph({alignment:'center',spacing:{after:120},children:[new TextRun({text,bold:true,size,color:navy})]});
  const table = new Table({
    layout:TableLayoutType.FIXED,columnWidths:widths,width:{size:14840,type:WidthType.DXA},
    margins:{top:75,bottom:75,left:70,right:70},
    rows:[headers,...rows].map((values,n)=>new TableRow({
      tableHeader:n===0,cantSplit:true,
      children:values.map((value,i)=>new TableCell({
        width:{size:widths[i],type:WidthType.DXA},
        shading:{fill:n===0?navy:n%2?'FFFFFF':'F0F5FA'},
        children:[new Paragraph({alignment:n===0||i===0?'center':'left',spacing:{after:0},
          children:[new TextRun({text:String(value),font:'Calibri',size:20,bold:n===0||i===0,color:n===0?'FFFFFF':navy})]})]
      }))
    }))
  });
  const page={size:{width:11906,height:16838,orientation:PageOrientation.LANDSCAPE},margin:{top:800,bottom:800,left:990,right:990}};
  return Packer.toBuffer(new Document({sections:[{properties:{page},children:[paragraph(title,30),paragraph(subtitle,22),table]}]}));
}

async function exportList(rpc,format) {
  const rows=await allParticipants(rpc);
  if(!rows.length)throw Object.assign(new Error('There are no registrations to export.'),{status:404});
  const date=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata'}).format(new Date()).replaceAll('/','.');
  const subtitle='As of '+date+' (IST)  •  '+rows.length+' registered';
  const buffer=await (format==='xlsx'?excel:word)(rows,subtitle);
  return {buffer,filename:'NeuroMet-Registrations-'+date+'.'+format};
}
module.exports={exportList,participant,headers};
