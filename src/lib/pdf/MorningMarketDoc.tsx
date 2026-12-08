import React from "react";
import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatThaiDate } from "@/lib/date";
import type { MorningMarketPdfData } from "@/lib/summary/morning-market-pdf-data";

const S = StyleSheet.create({
  page:{fontFamily:"SarabunPDF",fontSize:15,paddingHorizontal:30,paddingTop:24,paddingBottom:44,color:"#17352e"},
  line:{height:3,marginBottom:7},
  title:{fontWeight:"bold",fontSize:27,marginBottom:3},
  note:{fontSize:15,lineHeight:1.15,color:"#394c47",marginBottom:4},
  sub:{fontSize:18,fontWeight:"bold",marginTop:6,marginBottom:2},
  cards:{flexDirection:"row",gap:10,marginTop:8,marginBottom:10},
  card:{width:"33%",flexShrink:1,padding:8,borderTopWidth:2},
  value:{fontSize:23,fontWeight:"bold"},
  row:{flexDirection:"row",borderBottomWidth:0.4,borderBottomColor:"#d4e3dd",paddingHorizontal:5},
  cell:{paddingHorizontal:4,fontSize:15,lineHeight:1.1},
  notes:{marginTop:7,padding:6,backgroundColor:"#f3f7f5"},
  foot:{position:"absolute",left:30,right:30,bottom:15,paddingTop:3,borderTopWidth:0.5,borderColor:"#d4e3dd",fontSize:15,color:"#394c47"},
});
const palette = {
  fruit:{ink:"#184c3e", pale:"#e6f2ed", title:"#17352e", cards:["#e6f2ed","#e6f2ed","#e6f2ed"]},
  vegetable:{ink:"#275475", pale:"#dfedf9", title:"#233857", cards:["#e2efff","#e6f4de","#ffeed8"]},
};
const dash="—";
const money=(x:number|null)=>x==null?dash:(x/100).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
const qty=(x:number|null)=>x==null?dash:(x/1000).toLocaleString("en-US",{maximumFractionDigits:3});
type Slot=MorningMarketPdfData["totals"]["withdrawal"];
const combined=(x:Slot)=>x.count? `${qty(x.milli)} / ${money(x.satang)}`:dash;

function chunks<T>(rows:readonly T[],limit:number):T[][] {
  if(!rows.length) return [[]];
  return Array.from({length:Math.ceil(rows.length/limit)},(_,i)=>rows.slice(i*limit,(i+1)*limit));
}
function table(head:string[], rows:string[][], w:number[], p:typeof palette.fruit, total=false, compact=false){
  return <View>{[head,...rows].map((values,i)=>{
    const header=i===0, sum=total&&i===rows.length;
    return <View key={i} wrap={false} style={[S.row,{
      paddingVertical:compact?2:5,backgroundColor:header?p.ink:sum?p.pale:i%2===0?"#f3f7f5":"#fff",
    }]}>
      {values.map((v,j)=><Text key={j} style={[S.cell,{width:`${w[j]}%`,textAlign:j===0||(w.length===6&&j===3)?"left":"right",
        color:header?"#fff":p.title,fontWeight:header||sum?"bold":"normal"}]}>{v||" "}</Text>)}
    </View>;
  })}</View>;
}
export function MorningMarketDoc({ data, date, previewLabel }: { data:MorningMarketPdfData; date:string; previewLabel?:string }){
  const fruit=data.scope==="fruit", theme=palette[data.scope], name=fruit?"ผลไม้":"ผัก";
  const head=(title:string,sub:string)=><>
    <View style={[S.line,{backgroundColor:theme.ink}]}/>
    <Text style={[S.title,{color:theme.title}]}>{title}</Text>
    <Text style={S.note}>{formatThaiDate(date)}  |  {sub}{previewLabel?"  |  "+previewLabel:""}</Text>
  </>;
  const footer=<Text fixed style={S.foot} render={({pageNumber,totalPages})=>
    `Bot-summary  |  ${formatThaiDate(date)}                                                         หน้า ${pageNumber} / ${totalPages}`}/>;
  const marketPages=chunks(data.markets,7);
  const returnPages=chunks(data.returns,26);
  const specialPages=fruit?chunks(data.markets,6):[];
  const marketCells=(r:MorningMarketPdfData["markets"][number])=>[
    r.market,money(r.withdrawal.satang),r.goodReturn.count?money(r.goodReturn.satang):dash,
    money(r.damagedReturn.satang),money(r.netSatang)+(r.netPartial&&r.netSatang!=null?"*":""),
  ];
  const t=data.totals;
  return <Document title={`รายงาน${name}รายตลาด ${date}`}>
    {marketPages.map((markets,i)=><Page key={`m${i}`} size="A4" orientation="landscape" style={S.page}>
      {head(`รายงาน${name}รายตลาด${i?" (ต่อ)":""}`,"ข้อมูลจากบันทึกเบิกและคืนในระบบ")}
      {i===0&&<View style={S.cards}>{([["ยอดเบิกตามเอกสาร",t.withdrawal.count?t.withdrawal.satang:null],
        [`${name}ในตลาด (คืนดี)`,t.goodReturn.count?t.goodReturn.satang:null],["ยอดเบิกหักคืน",t.netSatang]] as const).map(([label,value],j)=>
        <View key={label} style={[S.card,{backgroundColor:theme.cards[j],borderTopColor:theme.ink}]}>
          <Text>{label}</Text><Text style={S.value}>{money(value)}{value==null?"":" บาท"}</Text>
        </View>)}</View>}
      {table(["ตลาด","เบิก (บาท)","คืนดี (บาท)","คืนเสีย (บาท)","เบิกหักคืน (บาท)"],
        [...markets.map(marketCells),...(i===marketPages.length-1?[marketCells({...t,market:`รวม ${data.markets.length} ตลาด`})]:[])],
        [25,17.5,17.5,17.5,22.5],theme,i===marketPages.length-1)}
      {i===marketPages.length-1&&<View style={S.notes}>
        <Text style={S.note}>เบิกหักคืน = เบิก − คืนดี − คืนเสีย เฉพาะรอบที่มีเอกสารเบิกและคืนดี ไม่ใช่ยอดเงินที่ได้รับ</Text>
        <Text style={S.note}>{fruit?"นับทุกสินค้าที่บันทึกในตลาดผลไม้ รวมผักที่ขายในตลาดผลไม้ และไม่บวกยอดกล่องหรือถุงซ้ำ":"แสดงรายการในขอบเขตตลาดผัก ไม่รวมผลไม้กล่องหรือสับปะรด"}</Text>
        {(t.netPartial||data.skipped>0||t.withdrawal.unknown+t.goodReturn.unknown+t.damagedReturn.unknown>0)&&
          <Text style={S.note}>ขีด = ยังไม่ครบหรือคำนวณไม่ได้ • * ยอดสุทธิเฉพาะรอบที่มีข้อมูลครบ{data.skipped?` • นอกขอบเขตตลาดหรือประเภท ${data.skipped} รายการ`:""}</Text>}
      </View>}
      {footer}
    </Page>)}
    {returnPages.map((returns,i)=><Page key={`r${i}`} size="A4" orientation="landscape" style={S.page}>
      {head(`สินค้าคืนดีจากตลาด${name}${i?" (ต่อ)":""}`,"แยกตามชื่อและหน่วยที่บันทึก ไม่ใช่ยอดตรวจนับสต็อก")}
      {returns.length?table(["สินค้า","ชั่งคืน","มูลค่า (บาท)","สินค้า","ชั่งคืน","มูลค่า (บาท)"],
        Array.from({length:Math.ceil(returns.length/2)},(_,j)=>{
          const row=(r:(typeof returns)[number]|undefined)=>r?[r.name,r.milli==null?dash:`${qty(r.milli)} ${r.unit}`,money(r.satang)]:["","",""];
          return [...row(returns[j]),...row(returns[j+Math.ceil(returns.length/2)])];
        }),[22,12.5,15.5,22,12.5,15.5],theme):<Text style={S.note}>ไม่พบรายการคืนดีในขอบเขตรายงาน</Text>}
      {i===returnPages.length-1&&<View style={S.notes}><Text style={S.note}>ยอดคืนดีรวม {money(t.goodReturn.count?t.goodReturn.satang:null)}{t.goodReturn.satang==null?"":" บาท"}</Text></View>}
      {footer}
    </Page>)}
    {specialPages.map((markets,i)=><Page key={`s${i}`} size="A4" orientation="landscape" style={S.page}>
      {head(`ผลไม้กล่องและสับปะรดถุง${i?" (ต่อ)":""}`,"แยกจากสับปะรดลูก  |  ตัวเลขแต่ละช่อง = จำนวน / บาท")}
      {data.special.map(g=>{
        const only = g.markets.filter(r=>markets.some(m=>m.market===r.market));
        const cells=(r:typeof g.markets[number])=>[r.market,combined(r.withdrawal),combined(r.goodReturn),combined(r.damagedReturn)];
        return <View key={g.product} wrap={false}>
          <Text style={[S.sub,{color:theme.ink}]}>{g.product==="boxes"?"ผลไม้กล่อง (กล่อง)":"สับปะรดถุง (ถุง)"}</Text>
          {table(["ตลาด","เบิก","คืนดี","คืนเสีย"],
            [...only.map(cells),...(i===specialPages.length-1?[cells({...g.total,market:"รวมตามที่บันทึก"})]:[])],
            [31,23,23,23],theme,i===specialPages.length-1,true)}
        </View>;
      })}
      <View style={S.notes}><Text style={S.note}>ขีด = ไม่พบรายการหรือข้อมูลไม่ครบ • ไม่พบคืนเฉพาะสินค้า ไม่ได้แปลว่าขายหมด</Text></View>
      {footer}
    </Page>)}
  </Document>;
}
