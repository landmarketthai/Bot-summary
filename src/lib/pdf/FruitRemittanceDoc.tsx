import React from "react";
import { Document, Page, Text, View, StyleSheet } from "@react-pdf/renderer";
import { formatThaiDate } from "@/lib/date";
import type { FruitRemittance } from "@/lib/summary/fruit-remittance";

const teal = "#125849",
  pale = "#eef6f2";
const styles = StyleSheet.create({
  page: {
    fontFamily: "SarabunPDF",
    fontSize: 15,
    color: "#162b29",
    padding: 28,
    paddingBottom: 42,
  },
  title: { fontSize: 25, fontWeight: "bold", marginBottom: 5 },
  note: { fontSize: 15, color: "#48605c", marginBottom: 5 },
  card: {
    width: "49%",
    padding: 8,
    backgroundColor: pale,
    borderRadius: 4,
    marginBottom: 6,
  },
  value: { fontSize: 21, color: teal, fontWeight: "bold" },
  row: {
    flexDirection: "row",
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderBottomWidth: 0.5,
    borderBottomColor: "#d9e4e0",
  },
  footer: {
    position: "absolute",
    bottom: 12,
    left: 28,
    right: 28,
    color: teal,
    textAlign: "right",
    fontSize: 15,
  },
});
const money = (n: number | null, signed = false) =>
  n === null
    ? "—"
    : (signed && n > 0 ? "+" : "") +
      (n / 100).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
function cells(
  values: string[],
  widths: string[],
  header = false,
  stripe = false,
) {
  return (
    <View
      wrap={false}
      style={[
        styles.row,
        { backgroundColor: header ? teal : stripe ? pale : "white" },
      ]}
    >
      {values.map((v, i) => (
        <Text
          key={i}
          style={{
            width: widths[i],
            textAlign: i ? "right" : "left",
            fontWeight: header ? "bold" : "normal",
            color: header ? "white" : "#162b29",
          }}
        >
          {v}
          {"\u00a0"}
        </Text>
      ))}
    </View>
  );
}
function chunks<T>(rows: T[], limit: number) {
  const pages: T[][] = [];
  for (let i = 0; i < rows.length; i += limit)
    pages.push(rows.slice(i, i + limit));
  return pages;
}
export function FruitRemittanceDoc({
  data,
  date,
  unknown,
}: {
  data: FruitRemittance;
  date: string;
  unknown?: {
    count: number;
    withdrawalSatang: number;
    returnSatang: number;
    damageSatang: number;
  };
}) {
  const marketPages = chunks(data.rows, 7);
  if (!marketPages.length) marketPages.push([]);
  const widths = ["31%", "23%", "23%", "23%"];
  const title = (heading: string) => (
    <>
      <Text style={styles.note}>รายงานรอบขาย {formatThaiDate(date)}</Text>
      <Text style={styles.title}>{heading}</Text>
    </>
  );
  const footer = (
    <Text
      fixed
      style={styles.footer}
      render={({ pageNumber, totalPages }) =>
        `หน้า ${pageNumber} / ${totalPages}`
      }
    />
  );
  const paired = data.rows.filter((r) => r.variance !== null).length;
  return (
    <Document title={`เทียบยอดขายผลไม้กับใบขาว ${date}`}>
      {marketPages.map((rows, page) => (
        <Page key={page} size="A4" style={styles.page}>
          {title(page ? "ยอดตามตลาด (ต่อ)" : "เทียบยอดขายผลไม้กับใบขาว")}
          {page === 0 && (
            <>
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                }}
              >
                {(
                  [
                    ["ผลไม้ในตลาด", data.goods],
                    ["ยอดตามใบขาว", data.bill],
                    ["ยอดต้องส่ง", data.due],
                    ["เงินขาด/เกิน", data.variance],
                  ] as const
                ).map(([label, value]) => (
                  <View key={label} style={styles.card}>
                    <Text>{label}</Text>
                    <Text style={styles.value}>
                      {money(value, label === "เงินขาด/เกิน")}
                      {value != null ? " บาท" : ""}
                    </Text>
                  </View>
                ))}
              </View>
              <Text style={styles.note}>
                ผลไม้ในตลาดคือมูลค่าคืนดีเฉพาะผลไม้ตามราคาที่บันทึก • ยอดต้องส่ง = เบิก − คืนดี − คืนเสีย
                ก่อนหักค่าใช้จ่ายและค่าแรง
              </Text>
              <Text style={styles.note}>
                ยอดส่งเงินคือยอดขายรวมตามใบขาว • เงินขาด/เกิน = ใบขาว − ยอดต้องส่ง
                เฉพาะรอบที่จับคู่ได้
              </Text>
              <Text style={styles.note}>
                จาก {data.rows.length} ตลาด • มีใบคืน{" "}
                {data.rows.filter((r) => r.hasReturn).length} • มียอดใบขาว{" "}
                {data.rows.filter((r) => r.bill != null).length} • เทียบได้{" "}
                {paired}
              </Text>
              {!data.billsAvailable && (
                <Text style={styles.note}>อ่านข้อมูลใบขาวไม่ได้</Text>
              )}
              {data.unassigned > 0 && (
                <Text style={styles.note}>
                  รอตรวจขอบเขตตลาด {data.unassigned} รายการ
                </Text>
              )}
            </>
          )}
          {rows.length > 0 ? (
            cells(["ตลาด", "ยอดต้องส่ง", "ยอดส่งเงิน", "เงินขาด/เกิน"], widths, true)
          ) : (
            <Text>ยังไม่มีเอกสารในขอบเขตรายงาน</Text>
          )}
          {rows.map((r, i) => (
            <React.Fragment key={r.market}>
              {cells(
                [
                  r.market,
                  (r.due === null
                    ? r.hasReturn
                      ? "รอตรวจเอกสาร"
                      : "รอเบิก–คืน"
                    : money(r.due)) +
                    (r.incompleteDocs && r.due != null ? "*" : ""),
                  (r.bill === null ? "รอใบขาว" : money(r.bill)) +
                    (r.incompleteBills && r.bill != null ? "*" : ""),
                  money(r.variance, true) + (r.partialPair ? "*" : ""),
                ],
                widths,
                false,
                i % 2 === 0,
              )}
            </React.Fragment>
          ))}
          {page === marketPages.length - 1 &&
            rows.length > 0 &&
            cells(
              [
                "รวมที่มีหลักฐาน",
                money(data.due),
                money(data.bill),
                money(data.variance, true),
              ],
              widths,
              false,
              true,
            )}
          {page === marketPages.length - 1 && data.recorded.count > 0 && (
            <Text style={styles.note}>
              เอกสารทุกหมวดในตลาดผลไม้ • เบิก{" "}
              {money(data.recorded.withdrawalSatang)} คืนดี{" "}
              {money(data.recorded.returnSatang)} คืนเสีย{" "}
              {money(data.recorded.damageSatang)} บาท
            </Text>
          )}
          {page === marketPages.length - 1 && data.recorded.unknown > 0 && (
            <Text style={styles.note}>
              มูลค่าหรือประเภทไม่ครบ {data.recorded.unknown} รายการ
            </Text>
          )}
          <Text style={styles.note}>
            — ยังไม่มีข้อมูลครบสำหรับช่องนั้น • * มีข้อมูลเพียงบางรอบ
          </Text>
          {page === marketPages.length - 1 && !!unknown?.count && (
            <Text style={styles.note}>
              รวมรายการรอจัดหมวด {unknown.count} รายการ • เบิก{" "}
              {money(unknown.withdrawalSatang)} คืนดี{" "}
              {money(unknown.returnSatang)} คืนเสีย {money(unknown.damageSatang)}{" "}
              บาท
            </Text>
          )}
          {footer}
        </Page>
      ))}
      {chunks(data.returns, 26).map((items, page) => (
        <Page key={"returns" + page} size="A4" style={styles.page}>
          {title("ผลไม้ดีที่ชั่งคืนจากตลาด")}
          <Text style={styles.note}>
            จำนวนตามใบชั่งคืน ไม่ใช่ยอดตรวจนับสต็อก • แยกตามชื่อและหน่วยที่บันทึก •
            มูลค่าคืนดีเฉพาะผลไม้ {money(data.goods)} บาท
          </Text>
          {data.invalidQuantities > 0 && (
            <Text style={styles.note}>
              จำนวนหรือหน่วยไม่ครบ {data.invalidQuantities} รายการ
            </Text>
          )}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {chunks(items, 13).map((column, index) => (
              <View key={index} style={{ width: "49%" }}>
                {cells(["รายการ / หน่วย", "จำนวน"], ["69%", "31%"], true)}
                {column.map((r, i) => (
                  <React.Fragment key={JSON.stringify([r.unit, r.name])}>
                    {cells(
                      [
                        r.name + " (" + r.unit + ")",
                        (r.milli / 1000).toLocaleString("en-US", {
                          maximumFractionDigits: 3,
                        }),
                      ],
                      ["69%", "31%"],
                      false,
                      i % 2 === 0,
                    )}
                  </React.Fragment>
                ))}
              </View>
            ))}
          </View>
          {footer}
        </Page>
      ))}
    </Document>
  );
}
