// Auto-generated. 杭州市区划已更新为最新数据（2024），含镇/街级。
// Province → city → district → town/street tree for antd Cascader.
//
// ⚠️ 本文件由 `pnpm divisions`（scripts/shared/generate-divisions.cjs）自动生成，
//   平时不要手改。区划调整（如杭州新增/撤销区）时：
//     1. 升级 `china-area-data` 依赖
//     2. 跑 `pnpm divisions` 重生成此文件
//     3. 提交新的 lib/shared/china-divisions.ts
//   直接编辑会被下次 `pnpm divisions` 覆盖。

export type DivisionNode = {
  value: string;
  label: string;
  isLeaf?: boolean;
  children?: DivisionNode[];
};

export const DIVISIONS: DivisionNode[] = [
  {
    "value": "110000",
    "label": "北京市",
    "children": [
      {
        "value": "110101",
        "label": "东城区",
        "isLeaf": true
      },
      {
        "value": "110102",
        "label": "西城区",
        "isLeaf": true
      },
      {
        "value": "110105",
        "label": "朝阳区",
        "isLeaf": true
      },
      {
        "value": "110106",
        "label": "丰台区",
        "isLeaf": true
      },
      {
        "value": "110107",
        "label": "石景山区",
        "isLeaf": true
      },
      {
        "value": "110108",
        "label": "海淀区",
        "isLeaf": true
      },
      {
        "value": "110109",
        "label": "门头沟区",
        "isLeaf": true
      },
      {
        "value": "110111",
        "label": "房山区",
        "isLeaf": true
      },
      {
        "value": "110112",
        "label": "通州区",
        "isLeaf": true
      },
      {
        "value": "110113",
        "label": "顺义区",
        "isLeaf": true
      },
      {
        "value": "110114",
        "label": "昌平区",
        "isLeaf": true
      },
      {
        "value": "110115",
        "label": "大兴区",
        "isLeaf": true
      },
      {
        "value": "110116",
        "label": "怀柔区",
        "isLeaf": true
      },
      {
        "value": "110117",
        "label": "平谷区",
        "isLeaf": true
      },
      {
        "value": "110118",
        "label": "密云区",
        "isLeaf": true
      },
      {
        "value": "110119",
        "label": "延庆区",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "120000",
    "label": "天津市",
    "children": [
      {
        "value": "120101",
        "label": "和平区",
        "isLeaf": true
      },
      {
        "value": "120102",
        "label": "河东区",
        "isLeaf": true
      },
      {
        "value": "120103",
        "label": "河西区",
        "isLeaf": true
      },
      {
        "value": "120104",
        "label": "南开区",
        "isLeaf": true
      },
      {
        "value": "120105",
        "label": "河北区",
        "isLeaf": true
      },
      {
        "value": "120106",
        "label": "红桥区",
        "isLeaf": true
      },
      {
        "value": "120110",
        "label": "东丽区",
        "isLeaf": true
      },
      {
        "value": "120111",
        "label": "西青区",
        "isLeaf": true
      },
      {
        "value": "120112",
        "label": "津南区",
        "isLeaf": true
      },
      {
        "value": "120113",
        "label": "北辰区",
        "isLeaf": true
      },
      {
        "value": "120114",
        "label": "武清区",
        "isLeaf": true
      },
      {
        "value": "120115",
        "label": "宝坻区",
        "isLeaf": true
      },
      {
        "value": "120116",
        "label": "滨海新区",
        "isLeaf": true
      },
      {
        "value": "120117",
        "label": "宁河区",
        "isLeaf": true
      },
      {
        "value": "120118",
        "label": "静海区",
        "isLeaf": true
      },
      {
        "value": "120119",
        "label": "蓟州区",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "130000",
    "label": "河北省",
    "children": [
      {
        "value": "130100",
        "label": "石家庄市",
        "isLeaf": true
      },
      {
        "value": "130200",
        "label": "唐山市",
        "isLeaf": true
      },
      {
        "value": "130300",
        "label": "秦皇岛市",
        "isLeaf": true
      },
      {
        "value": "130400",
        "label": "邯郸市",
        "isLeaf": true
      },
      {
        "value": "130500",
        "label": "邢台市",
        "isLeaf": true
      },
      {
        "value": "130600",
        "label": "保定市",
        "isLeaf": true
      },
      {
        "value": "130700",
        "label": "张家口市",
        "isLeaf": true
      },
      {
        "value": "130800",
        "label": "承德市",
        "isLeaf": true
      },
      {
        "value": "130900",
        "label": "沧州市",
        "isLeaf": true
      },
      {
        "value": "131000",
        "label": "廊坊市",
        "isLeaf": true
      },
      {
        "value": "131100",
        "label": "衡水市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "140000",
    "label": "山西省",
    "children": [
      {
        "value": "140100",
        "label": "太原市",
        "isLeaf": true
      },
      {
        "value": "140200",
        "label": "大同市",
        "isLeaf": true
      },
      {
        "value": "140300",
        "label": "阳泉市",
        "isLeaf": true
      },
      {
        "value": "140400",
        "label": "长治市",
        "isLeaf": true
      },
      {
        "value": "140500",
        "label": "晋城市",
        "isLeaf": true
      },
      {
        "value": "140600",
        "label": "朔州市",
        "isLeaf": true
      },
      {
        "value": "140700",
        "label": "晋中市",
        "isLeaf": true
      },
      {
        "value": "140800",
        "label": "运城市",
        "isLeaf": true
      },
      {
        "value": "140900",
        "label": "忻州市",
        "isLeaf": true
      },
      {
        "value": "141000",
        "label": "临汾市",
        "isLeaf": true
      },
      {
        "value": "141100",
        "label": "吕梁市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "150000",
    "label": "内蒙古自治区",
    "children": [
      {
        "value": "150100",
        "label": "呼和浩特市",
        "isLeaf": true
      },
      {
        "value": "150200",
        "label": "包头市",
        "isLeaf": true
      },
      {
        "value": "150300",
        "label": "乌海市",
        "isLeaf": true
      },
      {
        "value": "150400",
        "label": "赤峰市",
        "isLeaf": true
      },
      {
        "value": "150500",
        "label": "通辽市",
        "isLeaf": true
      },
      {
        "value": "150600",
        "label": "鄂尔多斯市",
        "isLeaf": true
      },
      {
        "value": "150700",
        "label": "呼伦贝尔市",
        "isLeaf": true
      },
      {
        "value": "150800",
        "label": "巴彦淖尔市",
        "isLeaf": true
      },
      {
        "value": "150900",
        "label": "乌兰察布市",
        "isLeaf": true
      },
      {
        "value": "152200",
        "label": "兴安盟",
        "isLeaf": true
      },
      {
        "value": "152500",
        "label": "锡林郭勒盟",
        "isLeaf": true
      },
      {
        "value": "152900",
        "label": "阿拉善盟",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "210000",
    "label": "辽宁省",
    "children": [
      {
        "value": "210100",
        "label": "沈阳市",
        "isLeaf": true
      },
      {
        "value": "210200",
        "label": "大连市",
        "isLeaf": true
      },
      {
        "value": "210300",
        "label": "鞍山市",
        "isLeaf": true
      },
      {
        "value": "210400",
        "label": "抚顺市",
        "isLeaf": true
      },
      {
        "value": "210500",
        "label": "本溪市",
        "isLeaf": true
      },
      {
        "value": "210600",
        "label": "丹东市",
        "isLeaf": true
      },
      {
        "value": "210700",
        "label": "锦州市",
        "isLeaf": true
      },
      {
        "value": "210800",
        "label": "营口市",
        "isLeaf": true
      },
      {
        "value": "210900",
        "label": "阜新市",
        "isLeaf": true
      },
      {
        "value": "211000",
        "label": "辽阳市",
        "isLeaf": true
      },
      {
        "value": "211100",
        "label": "盘锦市",
        "isLeaf": true
      },
      {
        "value": "211200",
        "label": "铁岭市",
        "isLeaf": true
      },
      {
        "value": "211300",
        "label": "朝阳市",
        "isLeaf": true
      },
      {
        "value": "211400",
        "label": "葫芦岛市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "220000",
    "label": "吉林省",
    "children": [
      {
        "value": "220100",
        "label": "长春市",
        "isLeaf": true
      },
      {
        "value": "220200",
        "label": "吉林市",
        "isLeaf": true
      },
      {
        "value": "220300",
        "label": "四平市",
        "isLeaf": true
      },
      {
        "value": "220400",
        "label": "辽源市",
        "isLeaf": true
      },
      {
        "value": "220500",
        "label": "通化市",
        "isLeaf": true
      },
      {
        "value": "220600",
        "label": "白山市",
        "isLeaf": true
      },
      {
        "value": "220700",
        "label": "松原市",
        "isLeaf": true
      },
      {
        "value": "220800",
        "label": "白城市",
        "isLeaf": true
      },
      {
        "value": "222400",
        "label": "延边朝鲜族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "230000",
    "label": "黑龙江省",
    "children": [
      {
        "value": "230100",
        "label": "哈尔滨市",
        "isLeaf": true
      },
      {
        "value": "230200",
        "label": "齐齐哈尔市",
        "isLeaf": true
      },
      {
        "value": "230300",
        "label": "鸡西市",
        "isLeaf": true
      },
      {
        "value": "230400",
        "label": "鹤岗市",
        "isLeaf": true
      },
      {
        "value": "230500",
        "label": "双鸭山市",
        "isLeaf": true
      },
      {
        "value": "230600",
        "label": "大庆市",
        "isLeaf": true
      },
      {
        "value": "230700",
        "label": "伊春市",
        "isLeaf": true
      },
      {
        "value": "230800",
        "label": "佳木斯市",
        "isLeaf": true
      },
      {
        "value": "230900",
        "label": "七台河市",
        "isLeaf": true
      },
      {
        "value": "231000",
        "label": "牡丹江市",
        "isLeaf": true
      },
      {
        "value": "231100",
        "label": "黑河市",
        "isLeaf": true
      },
      {
        "value": "231200",
        "label": "绥化市",
        "isLeaf": true
      },
      {
        "value": "232700",
        "label": "大兴安岭地区",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "310000",
    "label": "上海市",
    "children": [
      {
        "value": "310101",
        "label": "黄浦区",
        "isLeaf": true
      },
      {
        "value": "310104",
        "label": "徐汇区",
        "isLeaf": true
      },
      {
        "value": "310105",
        "label": "长宁区",
        "isLeaf": true
      },
      {
        "value": "310106",
        "label": "静安区",
        "isLeaf": true
      },
      {
        "value": "310107",
        "label": "普陀区",
        "isLeaf": true
      },
      {
        "value": "310109",
        "label": "虹口区",
        "isLeaf": true
      },
      {
        "value": "310110",
        "label": "杨浦区",
        "isLeaf": true
      },
      {
        "value": "310112",
        "label": "闵行区",
        "isLeaf": true
      },
      {
        "value": "310113",
        "label": "宝山区",
        "isLeaf": true
      },
      {
        "value": "310114",
        "label": "嘉定区",
        "isLeaf": true
      },
      {
        "value": "310115",
        "label": "浦东新区",
        "isLeaf": true
      },
      {
        "value": "310116",
        "label": "金山区",
        "isLeaf": true
      },
      {
        "value": "310117",
        "label": "松江区",
        "isLeaf": true
      },
      {
        "value": "310118",
        "label": "青浦区",
        "isLeaf": true
      },
      {
        "value": "310120",
        "label": "奉贤区",
        "isLeaf": true
      },
      {
        "value": "310151",
        "label": "崇明区",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "320000",
    "label": "江苏省",
    "children": [
      {
        "value": "320100",
        "label": "南京市",
        "isLeaf": true
      },
      {
        "value": "320200",
        "label": "无锡市",
        "isLeaf": true
      },
      {
        "value": "320300",
        "label": "徐州市",
        "isLeaf": true
      },
      {
        "value": "320400",
        "label": "常州市",
        "isLeaf": true
      },
      {
        "value": "320500",
        "label": "苏州市",
        "isLeaf": true
      },
      {
        "value": "320600",
        "label": "南通市",
        "isLeaf": true
      },
      {
        "value": "320700",
        "label": "连云港市",
        "isLeaf": true
      },
      {
        "value": "320800",
        "label": "淮安市",
        "isLeaf": true
      },
      {
        "value": "320900",
        "label": "盐城市",
        "isLeaf": true
      },
      {
        "value": "321000",
        "label": "扬州市",
        "isLeaf": true
      },
      {
        "value": "321100",
        "label": "镇江市",
        "isLeaf": true
      },
      {
        "value": "321200",
        "label": "泰州市",
        "isLeaf": true
      },
      {
        "value": "321300",
        "label": "宿迁市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "330000",
    "label": "浙江省",
    "children": [
      {
        "value": "330100",
        "label": "杭州市",
        "isLeaf": false,
        "children": [
          {
            "value": "330102",
            "label": "上城区",
            "isLeaf": false,
            "children": [
              {
                "value": "330102_清波街道",
                "label": "清波街道",
                "isLeaf": true
              },
              {
                "value": "330102_湖滨街道",
                "label": "湖滨街道",
                "isLeaf": true
              },
              {
                "value": "330102_小营街道",
                "label": "小营街道",
                "isLeaf": true
              },
              {
                "value": "330102_南星街道",
                "label": "南星街道",
                "isLeaf": true
              },
              {
                "value": "330102_紫阳街道",
                "label": "紫阳街道",
                "isLeaf": true
              },
              {
                "value": "330102_望江街道",
                "label": "望江街道",
                "isLeaf": true
              },
              {
                "value": "330102_采荷街道",
                "label": "采荷街道",
                "isLeaf": true
              },
              {
                "value": "330102_凯旋街道",
                "label": "凯旋街道",
                "isLeaf": true
              },
              {
                "value": "330102_四季青街道",
                "label": "四季青街道",
                "isLeaf": true
              },
              {
                "value": "330102_闸弄口街道",
                "label": "闸弄口街道",
                "isLeaf": true
              },
              {
                "value": "330102_彭埠街道",
                "label": "彭埠街道",
                "isLeaf": true
              },
              {
                "value": "330102_笕桥街道",
                "label": "笕桥街道",
                "isLeaf": true
              },
              {
                "value": "330102_丁兰街道",
                "label": "丁兰街道",
                "isLeaf": true
              },
              {
                "value": "330102_九堡街道",
                "label": "九堡街道",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330105",
            "label": "拱墅区",
            "isLeaf": false,
            "children": [
              {
                "value": "330105_米市巷街道",
                "label": "米市巷街道",
                "isLeaf": true
              },
              {
                "value": "330105_湖墅街道",
                "label": "湖墅街道",
                "isLeaf": true
              },
              {
                "value": "330105_小河街道",
                "label": "小河街道",
                "isLeaf": true
              },
              {
                "value": "330105_和睦街道",
                "label": "和睦街道",
                "isLeaf": true
              },
              {
                "value": "330105_拱宸桥街道",
                "label": "拱宸桥街道",
                "isLeaf": true
              },
              {
                "value": "330105_大关街道",
                "label": "大关街道",
                "isLeaf": true
              },
              {
                "value": "330105_上塘街道",
                "label": "上塘街道",
                "isLeaf": true
              },
              {
                "value": "330105_半山街道",
                "label": "半山街道",
                "isLeaf": true
              },
              {
                "value": "330105_康桥街道",
                "label": "康桥街道",
                "isLeaf": true
              },
              {
                "value": "330105_祥符街道",
                "label": "祥符街道",
                "isLeaf": true
              },
              {
                "value": "330105_长庆街道",
                "label": "长庆街道",
                "isLeaf": true
              },
              {
                "value": "330105_武林街道",
                "label": "武林街道",
                "isLeaf": true
              },
              {
                "value": "330105_天水街道",
                "label": "天水街道",
                "isLeaf": true
              },
              {
                "value": "330105_朝晖街道",
                "label": "朝晖街道",
                "isLeaf": true
              },
              {
                "value": "330105_文晖街道",
                "label": "文晖街道",
                "isLeaf": true
              },
              {
                "value": "330105_东新街道",
                "label": "东新街道",
                "isLeaf": true
              },
              {
                "value": "330105_石桥街道",
                "label": "石桥街道",
                "isLeaf": true
              },
              {
                "value": "330105_潮鸣街道",
                "label": "潮鸣街道",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330106",
            "label": "西湖区",
            "isLeaf": false,
            "children": [
              {
                "value": "330106_北山街道",
                "label": "北山街道",
                "isLeaf": true
              },
              {
                "value": "330106_西溪街道",
                "label": "西溪街道",
                "isLeaf": true
              },
              {
                "value": "330106_翠苑街道",
                "label": "翠苑街道",
                "isLeaf": true
              },
              {
                "value": "330106_古荡街道",
                "label": "古荡街道",
                "isLeaf": true
              },
              {
                "value": "330106_文新街道",
                "label": "文新街道",
                "isLeaf": true
              },
              {
                "value": "330106_蒋村街道",
                "label": "蒋村街道",
                "isLeaf": true
              },
              {
                "value": "330106_灵隐街道",
                "label": "灵隐街道",
                "isLeaf": true
              },
              {
                "value": "330106_留下街道",
                "label": "留下街道",
                "isLeaf": true
              },
              {
                "value": "330106_转塘街道",
                "label": "转塘街道",
                "isLeaf": true
              },
              {
                "value": "330106_三墩镇",
                "label": "三墩镇",
                "isLeaf": true
              },
              {
                "value": "330106_双浦镇",
                "label": "双浦镇",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330108",
            "label": "滨江区",
            "isLeaf": false,
            "children": [
              {
                "value": "330108_西兴街道",
                "label": "西兴街道",
                "isLeaf": true
              },
              {
                "value": "330108_长河街道",
                "label": "长河街道",
                "isLeaf": true
              },
              {
                "value": "330108_浦沿街道",
                "label": "浦沿街道",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330109",
            "label": "萧山区",
            "isLeaf": false,
            "children": [
              {
                "value": "330109_城厢街道",
                "label": "城厢街道",
                "isLeaf": true
              },
              {
                "value": "330109_北干街道",
                "label": "北干街道",
                "isLeaf": true
              },
              {
                "value": "330109_蜀山街道",
                "label": "蜀山街道",
                "isLeaf": true
              },
              {
                "value": "330109_新塘街道",
                "label": "新塘街道",
                "isLeaf": true
              },
              {
                "value": "330109_盈丰街道",
                "label": "盈丰街道",
                "isLeaf": true
              },
              {
                "value": "330109_宁围街道",
                "label": "宁围街道",
                "isLeaf": true
              },
              {
                "value": "330109_新街街道",
                "label": "新街街道",
                "isLeaf": true
              },
              {
                "value": "330109_闻堰街道",
                "label": "闻堰街道",
                "isLeaf": true
              },
              {
                "value": "330109_南阳街道",
                "label": "南阳街道",
                "isLeaf": true
              },
              {
                "value": "330109_靖江街道",
                "label": "靖江街道",
                "isLeaf": true
              },
              {
                "value": "330109_义蓬街道",
                "label": "义蓬街道",
                "isLeaf": true
              },
              {
                "value": "330109_河庄街道",
                "label": "河庄街道",
                "isLeaf": true
              },
              {
                "value": "330109_新湾街道",
                "label": "新湾街道",
                "isLeaf": true
              },
              {
                "value": "330109_临江街道",
                "label": "临江街道",
                "isLeaf": true
              },
              {
                "value": "330109_前进街道",
                "label": "前进街道",
                "isLeaf": true
              },
              {
                "value": "330109_瓜沥镇",
                "label": "瓜沥镇",
                "isLeaf": true
              },
              {
                "value": "330109_临浦镇",
                "label": "临浦镇",
                "isLeaf": true
              },
              {
                "value": "330109_义桥镇",
                "label": "义桥镇",
                "isLeaf": true
              },
              {
                "value": "330109_所前镇",
                "label": "所前镇",
                "isLeaf": true
              },
              {
                "value": "330109_衙前镇",
                "label": "衙前镇",
                "isLeaf": true
              },
              {
                "value": "330109_浦阳镇",
                "label": "浦阳镇",
                "isLeaf": true
              },
              {
                "value": "330109_进化镇",
                "label": "进化镇",
                "isLeaf": true
              },
              {
                "value": "330109_戴村镇",
                "label": "戴村镇",
                "isLeaf": true
              },
              {
                "value": "330109_河上镇",
                "label": "河上镇",
                "isLeaf": true
              },
              {
                "value": "330109_楼塔镇",
                "label": "楼塔镇",
                "isLeaf": true
              },
              {
                "value": "330109_益农镇",
                "label": "益农镇",
                "isLeaf": true
              },
              {
                "value": "330109_党湾镇",
                "label": "党湾镇",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330110",
            "label": "余杭区",
            "isLeaf": false,
            "children": [
              {
                "value": "330110_余杭街道",
                "label": "余杭街道",
                "isLeaf": true
              },
              {
                "value": "330110_闲林街道",
                "label": "闲林街道",
                "isLeaf": true
              },
              {
                "value": "330110_仓前街道",
                "label": "仓前街道",
                "isLeaf": true
              },
              {
                "value": "330110_中泰街道",
                "label": "中泰街道",
                "isLeaf": true
              },
              {
                "value": "330110_五常街道",
                "label": "五常街道",
                "isLeaf": true
              },
              {
                "value": "330110_良渚街道",
                "label": "良渚街道",
                "isLeaf": true
              },
              {
                "value": "330110_仁和街道",
                "label": "仁和街道",
                "isLeaf": true
              },
              {
                "value": "330110_瓶窑镇",
                "label": "瓶窑镇",
                "isLeaf": true
              },
              {
                "value": "330110_径山镇",
                "label": "径山镇",
                "isLeaf": true
              },
              {
                "value": "330110_黄湖镇",
                "label": "黄湖镇",
                "isLeaf": true
              },
              {
                "value": "330110_鸬鸟镇",
                "label": "鸬鸟镇",
                "isLeaf": true
              },
              {
                "value": "330110_百丈镇",
                "label": "百丈镇",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330111",
            "label": "富阳区",
            "isLeaf": false,
            "children": [
              {
                "value": "330111_富春街道",
                "label": "富春街道",
                "isLeaf": true
              },
              {
                "value": "330111_春江街道",
                "label": "春江街道",
                "isLeaf": true
              },
              {
                "value": "330111_东洲街道",
                "label": "东洲街道",
                "isLeaf": true
              },
              {
                "value": "330111_鹿山街道",
                "label": "鹿山街道",
                "isLeaf": true
              },
              {
                "value": "330111_银湖街道",
                "label": "银湖街道",
                "isLeaf": true
              },
              {
                "value": "330111_大源镇",
                "label": "大源镇",
                "isLeaf": true
              },
              {
                "value": "330111_灵桥镇",
                "label": "灵桥镇",
                "isLeaf": true
              },
              {
                "value": "330111_里山镇",
                "label": "里山镇",
                "isLeaf": true
              },
              {
                "value": "330111_渔山乡",
                "label": "渔山乡",
                "isLeaf": true
              },
              {
                "value": "330111_常绿镇",
                "label": "常绿镇",
                "isLeaf": true
              },
              {
                "value": "330111_湖源乡",
                "label": "湖源乡",
                "isLeaf": true
              },
              {
                "value": "330111_万市镇",
                "label": "万市镇",
                "isLeaf": true
              },
              {
                "value": "330111_洞桥镇",
                "label": "洞桥镇",
                "isLeaf": true
              },
              {
                "value": "330111_新登镇",
                "label": "新登镇",
                "isLeaf": true
              },
              {
                "value": "330111_渌渚镇",
                "label": "渌渚镇",
                "isLeaf": true
              },
              {
                "value": "330111_胥口镇",
                "label": "胥口镇",
                "isLeaf": true
              },
              {
                "value": "330111_永昌镇",
                "label": "永昌镇",
                "isLeaf": true
              },
              {
                "value": "330111_常安镇",
                "label": "常安镇",
                "isLeaf": true
              },
              {
                "value": "330111_龙门镇",
                "label": "龙门镇",
                "isLeaf": true
              },
              {
                "value": "330111_上官乡",
                "label": "上官乡",
                "isLeaf": true
              },
              {
                "value": "330111_环山乡",
                "label": "环山乡",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330112",
            "label": "临安区",
            "isLeaf": false,
            "children": [
              {
                "value": "330112_锦城街道",
                "label": "锦城街道",
                "isLeaf": true
              },
              {
                "value": "330112_锦北街道",
                "label": "锦北街道",
                "isLeaf": true
              },
              {
                "value": "330112_锦南街道",
                "label": "锦南街道",
                "isLeaf": true
              },
              {
                "value": "330112_玲珑街道",
                "label": "玲珑街道",
                "isLeaf": true
              },
              {
                "value": "330112_青山湖街道",
                "label": "青山湖街道",
                "isLeaf": true
              },
              {
                "value": "330112_板桥镇",
                "label": "板桥镇",
                "isLeaf": true
              },
              {
                "value": "330112_高虹镇",
                "label": "高虹镇",
                "isLeaf": true
              },
              {
                "value": "330112_太湖源镇",
                "label": "太湖源镇",
                "isLeaf": true
              },
              {
                "value": "330112_於潜镇",
                "label": "於潜镇",
                "isLeaf": true
              },
              {
                "value": "330112_天目山镇",
                "label": "天目山镇",
                "isLeaf": true
              },
              {
                "value": "330112_太阳镇",
                "label": "太阳镇",
                "isLeaf": true
              },
              {
                "value": "330112_潜川镇",
                "label": "潜川镇",
                "isLeaf": true
              },
              {
                "value": "330112_昌化镇",
                "label": "昌化镇",
                "isLeaf": true
              },
              {
                "value": "330112_龙岗镇",
                "label": "龙岗镇",
                "isLeaf": true
              },
              {
                "value": "330112_河桥镇",
                "label": "河桥镇",
                "isLeaf": true
              },
              {
                "value": "330112_湍口镇",
                "label": "湍口镇",
                "isLeaf": true
              },
              {
                "value": "330112_清凉峰镇",
                "label": "清凉峰镇",
                "isLeaf": true
              },
              {
                "value": "330112_岛石镇",
                "label": "岛石镇",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330113",
            "label": "临平区",
            "isLeaf": false,
            "children": [
              {
                "value": "330113_临平街道",
                "label": "临平街道",
                "isLeaf": true
              },
              {
                "value": "330113_东湖街道",
                "label": "东湖街道",
                "isLeaf": true
              },
              {
                "value": "330113_南苑街道",
                "label": "南苑街道",
                "isLeaf": true
              },
              {
                "value": "330113_星桥街道",
                "label": "星桥街道",
                "isLeaf": true
              },
              {
                "value": "330113_乔司街道",
                "label": "乔司街道",
                "isLeaf": true
              },
              {
                "value": "330113_运河街道",
                "label": "运河街道",
                "isLeaf": true
              },
              {
                "value": "330113_崇贤街道",
                "label": "崇贤街道",
                "isLeaf": true
              },
              {
                "value": "330113_塘栖镇",
                "label": "塘栖镇",
                "isLeaf": true
              },
              {
                "value": "330113_临平经济技术开发区",
                "label": "临平经济技术开发区",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330114",
            "label": "钱塘区",
            "isLeaf": false,
            "children": [
              {
                "value": "330114_下沙街道",
                "label": "下沙街道",
                "isLeaf": true
              },
              {
                "value": "330114_白杨街道",
                "label": "白杨街道",
                "isLeaf": true
              },
              {
                "value": "330114_河庄街道",
                "label": "河庄街道",
                "isLeaf": true
              },
              {
                "value": "330114_义蓬街道",
                "label": "义蓬街道",
                "isLeaf": true
              },
              {
                "value": "330114_新湾街道",
                "label": "新湾街道",
                "isLeaf": true
              },
              {
                "value": "330114_临江街道",
                "label": "临江街道",
                "isLeaf": true
              },
              {
                "value": "330114_前进街道",
                "label": "前进街道",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330122",
            "label": "桐庐县",
            "isLeaf": false,
            "children": [
              {
                "value": "330122_桐君街道",
                "label": "桐君街道",
                "isLeaf": true
              },
              {
                "value": "330122_城南街道",
                "label": "城南街道",
                "isLeaf": true
              },
              {
                "value": "330122_凤川街道",
                "label": "凤川街道",
                "isLeaf": true
              },
              {
                "value": "330122_富春江镇",
                "label": "富春江镇",
                "isLeaf": true
              },
              {
                "value": "330122_横村镇",
                "label": "横村镇",
                "isLeaf": true
              },
              {
                "value": "330122_分水镇",
                "label": "分水镇",
                "isLeaf": true
              },
              {
                "value": "330122_瑶琳镇",
                "label": "瑶琳镇",
                "isLeaf": true
              },
              {
                "value": "330122_百江镇",
                "label": "百江镇",
                "isLeaf": true
              },
              {
                "value": "330122_江南镇",
                "label": "江南镇",
                "isLeaf": true
              },
              {
                "value": "330122_新合乡",
                "label": "新合乡",
                "isLeaf": true
              },
              {
                "value": "330122_莪山畲族乡",
                "label": "莪山畲族乡",
                "isLeaf": true
              },
              {
                "value": "330122_钟山乡",
                "label": "钟山乡",
                "isLeaf": true
              },
              {
                "value": "330122_合村乡",
                "label": "合村乡",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330127",
            "label": "淳安县",
            "isLeaf": false,
            "children": [
              {
                "value": "330127_千岛湖镇",
                "label": "千岛湖镇",
                "isLeaf": true
              },
              {
                "value": "330127_文昌镇",
                "label": "文昌镇",
                "isLeaf": true
              },
              {
                "value": "330127_石林镇",
                "label": "石林镇",
                "isLeaf": true
              },
              {
                "value": "330127_姜家镇",
                "label": "姜家镇",
                "isLeaf": true
              },
              {
                "value": "330127_梓桐镇",
                "label": "梓桐镇",
                "isLeaf": true
              },
              {
                "value": "330127_汾口镇",
                "label": "汾口镇",
                "isLeaf": true
              },
              {
                "value": "330127_大墅镇",
                "label": "大墅镇",
                "isLeaf": true
              },
              {
                "value": "330127_威坪镇",
                "label": "威坪镇",
                "isLeaf": true
              },
              {
                "value": "330127_临岐镇",
                "label": "临岐镇",
                "isLeaf": true
              },
              {
                "value": "330127_枫树岭镇",
                "label": "枫树岭镇",
                "isLeaf": true
              },
              {
                "value": "330127_中洲镇",
                "label": "中洲镇",
                "isLeaf": true
              },
              {
                "value": "330127_浪川乡",
                "label": "浪川乡",
                "isLeaf": true
              },
              {
                "value": "330127_鸠坑乡",
                "label": "鸠坑乡",
                "isLeaf": true
              },
              {
                "value": "330127_宋村乡",
                "label": "宋村乡",
                "isLeaf": true
              },
              {
                "value": "330127_金峰乡",
                "label": "金峰乡",
                "isLeaf": true
              },
              {
                "value": "330127_里商乡",
                "label": "里商乡",
                "isLeaf": true
              },
              {
                "value": "330127_安阳乡",
                "label": "安阳乡",
                "isLeaf": true
              },
              {
                "value": "330127_瑶山乡",
                "label": "瑶山乡",
                "isLeaf": true
              },
              {
                "value": "330127_屏门乡",
                "label": "屏门乡",
                "isLeaf": true
              },
              {
                "value": "330127_王阜乡",
                "label": "王阜乡",
                "isLeaf": true
              },
              {
                "value": "330127_左口乡",
                "label": "左口乡",
                "isLeaf": true
              },
              {
                "value": "330127_富文乡",
                "label": "富文乡",
                "isLeaf": true
              }
            ]
          },
          {
            "value": "330182",
            "label": "建德市",
            "isLeaf": false,
            "children": [
              {
                "value": "330182_新安江街道",
                "label": "新安江街道",
                "isLeaf": true
              },
              {
                "value": "330182_洋溪街道",
                "label": "洋溪街道",
                "isLeaf": true
              },
              {
                "value": "330182_更楼街道",
                "label": "更楼街道",
                "isLeaf": true
              },
              {
                "value": "330182_梅城镇",
                "label": "梅城镇",
                "isLeaf": true
              },
              {
                "value": "330182_寿昌镇",
                "label": "寿昌镇",
                "isLeaf": true
              },
              {
                "value": "330182_大同镇",
                "label": "大同镇",
                "isLeaf": true
              },
              {
                "value": "330182_乾潭镇",
                "label": "乾潭镇",
                "isLeaf": true
              },
              {
                "value": "330182_三都镇",
                "label": "三都镇",
                "isLeaf": true
              },
              {
                "value": "330182_杨村桥镇",
                "label": "杨村桥镇",
                "isLeaf": true
              },
              {
                "value": "330182_下涯镇",
                "label": "下涯镇",
                "isLeaf": true
              },
              {
                "value": "330182_大慈岩镇",
                "label": "大慈岩镇",
                "isLeaf": true
              },
              {
                "value": "330182_航头镇",
                "label": "航头镇",
                "isLeaf": true
              },
              {
                "value": "330182_李家镇",
                "label": "李家镇",
                "isLeaf": true
              },
              {
                "value": "330182_大洋镇",
                "label": "大洋镇",
                "isLeaf": true
              },
              {
                "value": "330182_莲花镇",
                "label": "莲花镇",
                "isLeaf": true
              },
              {
                "value": "330182_钦堂乡",
                "label": "钦堂乡",
                "isLeaf": true
              }
            ]
          }
        ]
      },
      {
        "value": "330200",
        "label": "宁波市",
        "isLeaf": true
      },
      {
        "value": "330300",
        "label": "温州市",
        "isLeaf": true
      },
      {
        "value": "330400",
        "label": "嘉兴市",
        "isLeaf": true
      },
      {
        "value": "330500",
        "label": "湖州市",
        "isLeaf": true
      },
      {
        "value": "330600",
        "label": "绍兴市",
        "isLeaf": true
      },
      {
        "value": "330700",
        "label": "金华市",
        "isLeaf": true
      },
      {
        "value": "330800",
        "label": "衢州市",
        "isLeaf": true
      },
      {
        "value": "330900",
        "label": "舟山市",
        "isLeaf": true
      },
      {
        "value": "331000",
        "label": "台州市",
        "isLeaf": true
      },
      {
        "value": "331100",
        "label": "丽水市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "340000",
    "label": "安徽省",
    "children": [
      {
        "value": "340100",
        "label": "合肥市",
        "isLeaf": true
      },
      {
        "value": "340200",
        "label": "芜湖市",
        "isLeaf": true
      },
      {
        "value": "340300",
        "label": "蚌埠市",
        "isLeaf": true
      },
      {
        "value": "340400",
        "label": "淮南市",
        "isLeaf": true
      },
      {
        "value": "340500",
        "label": "马鞍山市",
        "isLeaf": true
      },
      {
        "value": "340600",
        "label": "淮北市",
        "isLeaf": true
      },
      {
        "value": "340700",
        "label": "铜陵市",
        "isLeaf": true
      },
      {
        "value": "340800",
        "label": "安庆市",
        "isLeaf": true
      },
      {
        "value": "341000",
        "label": "黄山市",
        "isLeaf": true
      },
      {
        "value": "341100",
        "label": "滁州市",
        "isLeaf": true
      },
      {
        "value": "341200",
        "label": "阜阳市",
        "isLeaf": true
      },
      {
        "value": "341300",
        "label": "宿州市",
        "isLeaf": true
      },
      {
        "value": "341500",
        "label": "六安市",
        "isLeaf": true
      },
      {
        "value": "341600",
        "label": "亳州市",
        "isLeaf": true
      },
      {
        "value": "341700",
        "label": "池州市",
        "isLeaf": true
      },
      {
        "value": "341800",
        "label": "宣城市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "350000",
    "label": "福建省",
    "children": [
      {
        "value": "350100",
        "label": "福州市",
        "isLeaf": true
      },
      {
        "value": "350200",
        "label": "厦门市",
        "isLeaf": true
      },
      {
        "value": "350300",
        "label": "莆田市",
        "isLeaf": true
      },
      {
        "value": "350400",
        "label": "三明市",
        "isLeaf": true
      },
      {
        "value": "350500",
        "label": "泉州市",
        "isLeaf": true
      },
      {
        "value": "350600",
        "label": "漳州市",
        "isLeaf": true
      },
      {
        "value": "350700",
        "label": "南平市",
        "isLeaf": true
      },
      {
        "value": "350800",
        "label": "龙岩市",
        "isLeaf": true
      },
      {
        "value": "350900",
        "label": "宁德市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "360000",
    "label": "江西省",
    "children": [
      {
        "value": "360100",
        "label": "南昌市",
        "isLeaf": true
      },
      {
        "value": "360200",
        "label": "景德镇市",
        "isLeaf": true
      },
      {
        "value": "360300",
        "label": "萍乡市",
        "isLeaf": true
      },
      {
        "value": "360400",
        "label": "九江市",
        "isLeaf": true
      },
      {
        "value": "360500",
        "label": "新余市",
        "isLeaf": true
      },
      {
        "value": "360600",
        "label": "鹰潭市",
        "isLeaf": true
      },
      {
        "value": "360700",
        "label": "赣州市",
        "isLeaf": true
      },
      {
        "value": "360800",
        "label": "吉安市",
        "isLeaf": true
      },
      {
        "value": "360900",
        "label": "宜春市",
        "isLeaf": true
      },
      {
        "value": "361000",
        "label": "抚州市",
        "isLeaf": true
      },
      {
        "value": "361100",
        "label": "上饶市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "370000",
    "label": "山东省",
    "children": [
      {
        "value": "370100",
        "label": "济南市",
        "isLeaf": true
      },
      {
        "value": "370200",
        "label": "青岛市",
        "isLeaf": true
      },
      {
        "value": "370300",
        "label": "淄博市",
        "isLeaf": true
      },
      {
        "value": "370400",
        "label": "枣庄市",
        "isLeaf": true
      },
      {
        "value": "370500",
        "label": "东营市",
        "isLeaf": true
      },
      {
        "value": "370600",
        "label": "烟台市",
        "isLeaf": true
      },
      {
        "value": "370700",
        "label": "潍坊市",
        "isLeaf": true
      },
      {
        "value": "370800",
        "label": "济宁市",
        "isLeaf": true
      },
      {
        "value": "370900",
        "label": "泰安市",
        "isLeaf": true
      },
      {
        "value": "371000",
        "label": "威海市",
        "isLeaf": true
      },
      {
        "value": "371100",
        "label": "日照市",
        "isLeaf": true
      },
      {
        "value": "371300",
        "label": "临沂市",
        "isLeaf": true
      },
      {
        "value": "371400",
        "label": "德州市",
        "isLeaf": true
      },
      {
        "value": "371500",
        "label": "聊城市",
        "isLeaf": true
      },
      {
        "value": "371600",
        "label": "滨州市",
        "isLeaf": true
      },
      {
        "value": "371700",
        "label": "菏泽市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "410000",
    "label": "河南省",
    "children": [
      {
        "value": "410100",
        "label": "郑州市",
        "isLeaf": true
      },
      {
        "value": "410200",
        "label": "开封市",
        "isLeaf": true
      },
      {
        "value": "410300",
        "label": "洛阳市",
        "isLeaf": true
      },
      {
        "value": "410400",
        "label": "平顶山市",
        "isLeaf": true
      },
      {
        "value": "410500",
        "label": "安阳市",
        "isLeaf": true
      },
      {
        "value": "410600",
        "label": "鹤壁市",
        "isLeaf": true
      },
      {
        "value": "410700",
        "label": "新乡市",
        "isLeaf": true
      },
      {
        "value": "410800",
        "label": "焦作市",
        "isLeaf": true
      },
      {
        "value": "410900",
        "label": "濮阳市",
        "isLeaf": true
      },
      {
        "value": "411000",
        "label": "许昌市",
        "isLeaf": true
      },
      {
        "value": "411100",
        "label": "漯河市",
        "isLeaf": true
      },
      {
        "value": "411200",
        "label": "三门峡市",
        "isLeaf": true
      },
      {
        "value": "411300",
        "label": "南阳市",
        "isLeaf": true
      },
      {
        "value": "411400",
        "label": "商丘市",
        "isLeaf": true
      },
      {
        "value": "411500",
        "label": "信阳市",
        "isLeaf": true
      },
      {
        "value": "411600",
        "label": "周口市",
        "isLeaf": true
      },
      {
        "value": "411700",
        "label": "驻马店市",
        "isLeaf": true
      },
      {
        "value": "419000",
        "label": "省直辖县级行政区划",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "420000",
    "label": "湖北省",
    "children": [
      {
        "value": "420100",
        "label": "武汉市",
        "isLeaf": true
      },
      {
        "value": "420200",
        "label": "黄石市",
        "isLeaf": true
      },
      {
        "value": "420300",
        "label": "十堰市",
        "isLeaf": true
      },
      {
        "value": "420500",
        "label": "宜昌市",
        "isLeaf": true
      },
      {
        "value": "420600",
        "label": "襄阳市",
        "isLeaf": true
      },
      {
        "value": "420700",
        "label": "鄂州市",
        "isLeaf": true
      },
      {
        "value": "420800",
        "label": "荆门市",
        "isLeaf": true
      },
      {
        "value": "420900",
        "label": "孝感市",
        "isLeaf": true
      },
      {
        "value": "421000",
        "label": "荆州市",
        "isLeaf": true
      },
      {
        "value": "421100",
        "label": "黄冈市",
        "isLeaf": true
      },
      {
        "value": "421200",
        "label": "咸宁市",
        "isLeaf": true
      },
      {
        "value": "421300",
        "label": "随州市",
        "isLeaf": true
      },
      {
        "value": "422800",
        "label": "恩施土家族苗族自治州",
        "isLeaf": true
      },
      {
        "value": "429000",
        "label": "省直辖县级行政区划",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "430000",
    "label": "湖南省",
    "children": [
      {
        "value": "430100",
        "label": "长沙市",
        "isLeaf": true
      },
      {
        "value": "430200",
        "label": "株洲市",
        "isLeaf": true
      },
      {
        "value": "430300",
        "label": "湘潭市",
        "isLeaf": true
      },
      {
        "value": "430400",
        "label": "衡阳市",
        "isLeaf": true
      },
      {
        "value": "430500",
        "label": "邵阳市",
        "isLeaf": true
      },
      {
        "value": "430600",
        "label": "岳阳市",
        "isLeaf": true
      },
      {
        "value": "430700",
        "label": "常德市",
        "isLeaf": true
      },
      {
        "value": "430800",
        "label": "张家界市",
        "isLeaf": true
      },
      {
        "value": "430900",
        "label": "益阳市",
        "isLeaf": true
      },
      {
        "value": "431000",
        "label": "郴州市",
        "isLeaf": true
      },
      {
        "value": "431100",
        "label": "永州市",
        "isLeaf": true
      },
      {
        "value": "431200",
        "label": "怀化市",
        "isLeaf": true
      },
      {
        "value": "431300",
        "label": "娄底市",
        "isLeaf": true
      },
      {
        "value": "433100",
        "label": "湘西土家族苗族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "440000",
    "label": "广东省",
    "children": [
      {
        "value": "440100",
        "label": "广州市",
        "isLeaf": true
      },
      {
        "value": "440200",
        "label": "韶关市",
        "isLeaf": true
      },
      {
        "value": "440300",
        "label": "深圳市",
        "isLeaf": true
      },
      {
        "value": "440400",
        "label": "珠海市",
        "isLeaf": true
      },
      {
        "value": "440500",
        "label": "汕头市",
        "isLeaf": true
      },
      {
        "value": "440600",
        "label": "佛山市",
        "isLeaf": true
      },
      {
        "value": "440700",
        "label": "江门市",
        "isLeaf": true
      },
      {
        "value": "440800",
        "label": "湛江市",
        "isLeaf": true
      },
      {
        "value": "440900",
        "label": "茂名市",
        "isLeaf": true
      },
      {
        "value": "441200",
        "label": "肇庆市",
        "isLeaf": true
      },
      {
        "value": "441300",
        "label": "惠州市",
        "isLeaf": true
      },
      {
        "value": "441400",
        "label": "梅州市",
        "isLeaf": true
      },
      {
        "value": "441500",
        "label": "汕尾市",
        "isLeaf": true
      },
      {
        "value": "441600",
        "label": "河源市",
        "isLeaf": true
      },
      {
        "value": "441700",
        "label": "阳江市",
        "isLeaf": true
      },
      {
        "value": "441800",
        "label": "清远市",
        "isLeaf": true
      },
      {
        "value": "441900",
        "label": "东莞市",
        "isLeaf": true
      },
      {
        "value": "442000",
        "label": "中山市",
        "isLeaf": true
      },
      {
        "value": "445100",
        "label": "潮州市",
        "isLeaf": true
      },
      {
        "value": "445200",
        "label": "揭阳市",
        "isLeaf": true
      },
      {
        "value": "445300",
        "label": "云浮市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "450000",
    "label": "广西壮族自治区",
    "children": [
      {
        "value": "450100",
        "label": "南宁市",
        "isLeaf": true
      },
      {
        "value": "450200",
        "label": "柳州市",
        "isLeaf": true
      },
      {
        "value": "450300",
        "label": "桂林市",
        "isLeaf": true
      },
      {
        "value": "450400",
        "label": "梧州市",
        "isLeaf": true
      },
      {
        "value": "450500",
        "label": "北海市",
        "isLeaf": true
      },
      {
        "value": "450600",
        "label": "防城港市",
        "isLeaf": true
      },
      {
        "value": "450700",
        "label": "钦州市",
        "isLeaf": true
      },
      {
        "value": "450800",
        "label": "贵港市",
        "isLeaf": true
      },
      {
        "value": "450900",
        "label": "玉林市",
        "isLeaf": true
      },
      {
        "value": "451000",
        "label": "百色市",
        "isLeaf": true
      },
      {
        "value": "451100",
        "label": "贺州市",
        "isLeaf": true
      },
      {
        "value": "451200",
        "label": "河池市",
        "isLeaf": true
      },
      {
        "value": "451300",
        "label": "来宾市",
        "isLeaf": true
      },
      {
        "value": "451400",
        "label": "崇左市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "460000",
    "label": "海南省",
    "children": [
      {
        "value": "460100",
        "label": "海口市",
        "isLeaf": true
      },
      {
        "value": "460200",
        "label": "三亚市",
        "isLeaf": true
      },
      {
        "value": "460300",
        "label": "三沙市",
        "isLeaf": true
      },
      {
        "value": "460400",
        "label": "儋州市",
        "isLeaf": true
      },
      {
        "value": "469000",
        "label": "省直辖县级行政区划",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "500000",
    "label": "重庆市",
    "children": [
      {
        "value": "500101",
        "label": "万州区",
        "isLeaf": true
      },
      {
        "value": "500102",
        "label": "涪陵区",
        "isLeaf": true
      },
      {
        "value": "500103",
        "label": "渝中区",
        "isLeaf": true
      },
      {
        "value": "500104",
        "label": "大渡口区",
        "isLeaf": true
      },
      {
        "value": "500105",
        "label": "江北区",
        "isLeaf": true
      },
      {
        "value": "500106",
        "label": "沙坪坝区",
        "isLeaf": true
      },
      {
        "value": "500107",
        "label": "九龙坡区",
        "isLeaf": true
      },
      {
        "value": "500108",
        "label": "南岸区",
        "isLeaf": true
      },
      {
        "value": "500109",
        "label": "北碚区",
        "isLeaf": true
      },
      {
        "value": "500110",
        "label": "綦江区",
        "isLeaf": true
      },
      {
        "value": "500111",
        "label": "大足区",
        "isLeaf": true
      },
      {
        "value": "500112",
        "label": "渝北区",
        "isLeaf": true
      },
      {
        "value": "500113",
        "label": "巴南区",
        "isLeaf": true
      },
      {
        "value": "500114",
        "label": "黔江区",
        "isLeaf": true
      },
      {
        "value": "500115",
        "label": "长寿区",
        "isLeaf": true
      },
      {
        "value": "500116",
        "label": "江津区",
        "isLeaf": true
      },
      {
        "value": "500117",
        "label": "合川区",
        "isLeaf": true
      },
      {
        "value": "500118",
        "label": "永川区",
        "isLeaf": true
      },
      {
        "value": "500119",
        "label": "南川区",
        "isLeaf": true
      },
      {
        "value": "500120",
        "label": "璧山区",
        "isLeaf": true
      },
      {
        "value": "500151",
        "label": "铜梁区",
        "isLeaf": true
      },
      {
        "value": "500152",
        "label": "潼南区",
        "isLeaf": true
      },
      {
        "value": "500153",
        "label": "荣昌区",
        "isLeaf": true
      },
      {
        "value": "500154",
        "label": "开州区",
        "isLeaf": true
      },
      {
        "value": "500155",
        "label": "梁平区",
        "isLeaf": true
      },
      {
        "value": "500156",
        "label": "武隆区",
        "isLeaf": true
      },
      {
        "value": "500229",
        "label": "城口县",
        "isLeaf": true
      },
      {
        "value": "500230",
        "label": "丰都县",
        "isLeaf": true
      },
      {
        "value": "500231",
        "label": "垫江县",
        "isLeaf": true
      },
      {
        "value": "500233",
        "label": "忠县",
        "isLeaf": true
      },
      {
        "value": "500235",
        "label": "云阳县",
        "isLeaf": true
      },
      {
        "value": "500236",
        "label": "奉节县",
        "isLeaf": true
      },
      {
        "value": "500237",
        "label": "巫山县",
        "isLeaf": true
      },
      {
        "value": "500238",
        "label": "巫溪县",
        "isLeaf": true
      },
      {
        "value": "500240",
        "label": "石柱土家族自治县",
        "isLeaf": true
      },
      {
        "value": "500241",
        "label": "秀山土家族苗族自治县",
        "isLeaf": true
      },
      {
        "value": "500242",
        "label": "酉阳土家族苗族自治县",
        "isLeaf": true
      },
      {
        "value": "500243",
        "label": "彭水苗族土家族自治县",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "510000",
    "label": "四川省",
    "children": [
      {
        "value": "510100",
        "label": "成都市",
        "isLeaf": true
      },
      {
        "value": "510300",
        "label": "自贡市",
        "isLeaf": true
      },
      {
        "value": "510400",
        "label": "攀枝花市",
        "isLeaf": true
      },
      {
        "value": "510500",
        "label": "泸州市",
        "isLeaf": true
      },
      {
        "value": "510600",
        "label": "德阳市",
        "isLeaf": true
      },
      {
        "value": "510700",
        "label": "绵阳市",
        "isLeaf": true
      },
      {
        "value": "510800",
        "label": "广元市",
        "isLeaf": true
      },
      {
        "value": "510900",
        "label": "遂宁市",
        "isLeaf": true
      },
      {
        "value": "511000",
        "label": "内江市",
        "isLeaf": true
      },
      {
        "value": "511100",
        "label": "乐山市",
        "isLeaf": true
      },
      {
        "value": "511300",
        "label": "南充市",
        "isLeaf": true
      },
      {
        "value": "511400",
        "label": "眉山市",
        "isLeaf": true
      },
      {
        "value": "511500",
        "label": "宜宾市",
        "isLeaf": true
      },
      {
        "value": "511600",
        "label": "广安市",
        "isLeaf": true
      },
      {
        "value": "511700",
        "label": "达州市",
        "isLeaf": true
      },
      {
        "value": "511800",
        "label": "雅安市",
        "isLeaf": true
      },
      {
        "value": "511900",
        "label": "巴中市",
        "isLeaf": true
      },
      {
        "value": "512000",
        "label": "资阳市",
        "isLeaf": true
      },
      {
        "value": "513200",
        "label": "阿坝藏族羌族自治州",
        "isLeaf": true
      },
      {
        "value": "513300",
        "label": "甘孜藏族自治州",
        "isLeaf": true
      },
      {
        "value": "513400",
        "label": "凉山彝族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "520000",
    "label": "贵州省",
    "children": [
      {
        "value": "520100",
        "label": "贵阳市",
        "isLeaf": true
      },
      {
        "value": "520200",
        "label": "六盘水市",
        "isLeaf": true
      },
      {
        "value": "520300",
        "label": "遵义市",
        "isLeaf": true
      },
      {
        "value": "520400",
        "label": "安顺市",
        "isLeaf": true
      },
      {
        "value": "520500",
        "label": "毕节市",
        "isLeaf": true
      },
      {
        "value": "520600",
        "label": "铜仁市",
        "isLeaf": true
      },
      {
        "value": "522300",
        "label": "黔西南布依族苗族自治州",
        "isLeaf": true
      },
      {
        "value": "522600",
        "label": "黔东南苗族侗族自治州",
        "isLeaf": true
      },
      {
        "value": "522700",
        "label": "黔南布依族苗族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "530000",
    "label": "云南省",
    "children": [
      {
        "value": "530100",
        "label": "昆明市",
        "isLeaf": true
      },
      {
        "value": "530300",
        "label": "曲靖市",
        "isLeaf": true
      },
      {
        "value": "530400",
        "label": "玉溪市",
        "isLeaf": true
      },
      {
        "value": "530500",
        "label": "保山市",
        "isLeaf": true
      },
      {
        "value": "530600",
        "label": "昭通市",
        "isLeaf": true
      },
      {
        "value": "530700",
        "label": "丽江市",
        "isLeaf": true
      },
      {
        "value": "530800",
        "label": "普洱市",
        "isLeaf": true
      },
      {
        "value": "530900",
        "label": "临沧市",
        "isLeaf": true
      },
      {
        "value": "532300",
        "label": "楚雄彝族自治州",
        "isLeaf": true
      },
      {
        "value": "532500",
        "label": "红河哈尼族彝族自治州",
        "isLeaf": true
      },
      {
        "value": "532600",
        "label": "文山壮族苗族自治州",
        "isLeaf": true
      },
      {
        "value": "532800",
        "label": "西双版纳傣族自治州",
        "isLeaf": true
      },
      {
        "value": "532900",
        "label": "大理白族自治州",
        "isLeaf": true
      },
      {
        "value": "533100",
        "label": "德宏傣族景颇族自治州",
        "isLeaf": true
      },
      {
        "value": "533300",
        "label": "怒江傈僳族自治州",
        "isLeaf": true
      },
      {
        "value": "533400",
        "label": "迪庆藏族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "540000",
    "label": "西藏自治区",
    "children": [
      {
        "value": "540100",
        "label": "拉萨市",
        "isLeaf": true
      },
      {
        "value": "540200",
        "label": "日喀则市",
        "isLeaf": true
      },
      {
        "value": "540300",
        "label": "昌都市",
        "isLeaf": true
      },
      {
        "value": "540400",
        "label": "林芝市",
        "isLeaf": true
      },
      {
        "value": "540500",
        "label": "山南市",
        "isLeaf": true
      },
      {
        "value": "540600",
        "label": "那曲市",
        "isLeaf": true
      },
      {
        "value": "542500",
        "label": "阿里地区",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "610000",
    "label": "陕西省",
    "children": [
      {
        "value": "610100",
        "label": "西安市",
        "isLeaf": true
      },
      {
        "value": "610200",
        "label": "铜川市",
        "isLeaf": true
      },
      {
        "value": "610300",
        "label": "宝鸡市",
        "isLeaf": true
      },
      {
        "value": "610400",
        "label": "咸阳市",
        "isLeaf": true
      },
      {
        "value": "610500",
        "label": "渭南市",
        "isLeaf": true
      },
      {
        "value": "610600",
        "label": "延安市",
        "isLeaf": true
      },
      {
        "value": "610700",
        "label": "汉中市",
        "isLeaf": true
      },
      {
        "value": "610800",
        "label": "榆林市",
        "isLeaf": true
      },
      {
        "value": "610900",
        "label": "安康市",
        "isLeaf": true
      },
      {
        "value": "611000",
        "label": "商洛市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "620000",
    "label": "甘肃省",
    "children": [
      {
        "value": "620100",
        "label": "兰州市",
        "isLeaf": true
      },
      {
        "value": "620200",
        "label": "嘉峪关市",
        "isLeaf": true
      },
      {
        "value": "620300",
        "label": "金昌市",
        "isLeaf": true
      },
      {
        "value": "620400",
        "label": "白银市",
        "isLeaf": true
      },
      {
        "value": "620500",
        "label": "天水市",
        "isLeaf": true
      },
      {
        "value": "620600",
        "label": "武威市",
        "isLeaf": true
      },
      {
        "value": "620700",
        "label": "张掖市",
        "isLeaf": true
      },
      {
        "value": "620800",
        "label": "平凉市",
        "isLeaf": true
      },
      {
        "value": "620900",
        "label": "酒泉市",
        "isLeaf": true
      },
      {
        "value": "621000",
        "label": "庆阳市",
        "isLeaf": true
      },
      {
        "value": "621100",
        "label": "定西市",
        "isLeaf": true
      },
      {
        "value": "621200",
        "label": "陇南市",
        "isLeaf": true
      },
      {
        "value": "622900",
        "label": "临夏回族自治州",
        "isLeaf": true
      },
      {
        "value": "623000",
        "label": "甘南藏族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "630000",
    "label": "青海省",
    "children": [
      {
        "value": "630100",
        "label": "西宁市",
        "isLeaf": true
      },
      {
        "value": "630200",
        "label": "海东市",
        "isLeaf": true
      },
      {
        "value": "632200",
        "label": "海北藏族自治州",
        "isLeaf": true
      },
      {
        "value": "632300",
        "label": "黄南藏族自治州",
        "isLeaf": true
      },
      {
        "value": "632500",
        "label": "海南藏族自治州",
        "isLeaf": true
      },
      {
        "value": "632600",
        "label": "果洛藏族自治州",
        "isLeaf": true
      },
      {
        "value": "632700",
        "label": "玉树藏族自治州",
        "isLeaf": true
      },
      {
        "value": "632800",
        "label": "海西蒙古族藏族自治州",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "640000",
    "label": "宁夏回族自治区",
    "children": [
      {
        "value": "640100",
        "label": "银川市",
        "isLeaf": true
      },
      {
        "value": "640200",
        "label": "石嘴山市",
        "isLeaf": true
      },
      {
        "value": "640300",
        "label": "吴忠市",
        "isLeaf": true
      },
      {
        "value": "640400",
        "label": "固原市",
        "isLeaf": true
      },
      {
        "value": "640500",
        "label": "中卫市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "650000",
    "label": "新疆维吾尔自治区",
    "children": [
      {
        "value": "650100",
        "label": "乌鲁木齐市",
        "isLeaf": true
      },
      {
        "value": "650200",
        "label": "克拉玛依市",
        "isLeaf": true
      },
      {
        "value": "650400",
        "label": "吐鲁番市",
        "isLeaf": true
      },
      {
        "value": "650500",
        "label": "哈密市",
        "isLeaf": true
      },
      {
        "value": "652300",
        "label": "昌吉回族自治州",
        "isLeaf": true
      },
      {
        "value": "652700",
        "label": "博尔塔拉蒙古自治州",
        "isLeaf": true
      },
      {
        "value": "652800",
        "label": "巴音郭楞蒙古自治州",
        "isLeaf": true
      },
      {
        "value": "652900",
        "label": "阿克苏地区",
        "isLeaf": true
      },
      {
        "value": "653000",
        "label": "克孜勒苏柯尔克孜自治州",
        "isLeaf": true
      },
      {
        "value": "653100",
        "label": "喀什地区",
        "isLeaf": true
      },
      {
        "value": "653200",
        "label": "和田地区",
        "isLeaf": true
      },
      {
        "value": "654000",
        "label": "伊犁哈萨克自治州",
        "isLeaf": true
      },
      {
        "value": "654200",
        "label": "塔城地区",
        "isLeaf": true
      },
      {
        "value": "654300",
        "label": "阿勒泰地区",
        "isLeaf": true
      },
      {
        "value": "659000",
        "label": "自治区直辖县级行政区划",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "710000",
    "label": "台湾省",
    "children": [
      {
        "value": "710100",
        "label": "台北市",
        "isLeaf": true
      },
      {
        "value": "710200",
        "label": "高雄市",
        "isLeaf": true
      },
      {
        "value": "710300",
        "label": "基隆市",
        "isLeaf": true
      },
      {
        "value": "710400",
        "label": "台中市",
        "isLeaf": true
      },
      {
        "value": "710500",
        "label": "台南市",
        "isLeaf": true
      },
      {
        "value": "710600",
        "label": "新竹市",
        "isLeaf": true
      },
      {
        "value": "710700",
        "label": "嘉义市",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "810000",
    "label": "香港特别行政区",
    "children": [
      {
        "value": "810001",
        "label": "中西區",
        "isLeaf": true
      },
      {
        "value": "810002",
        "label": "灣仔區",
        "isLeaf": true
      },
      {
        "value": "810003",
        "label": "東區",
        "isLeaf": true
      },
      {
        "value": "810004",
        "label": "南區",
        "isLeaf": true
      },
      {
        "value": "810005",
        "label": "油尖旺區",
        "isLeaf": true
      },
      {
        "value": "810006",
        "label": "深水埗區",
        "isLeaf": true
      },
      {
        "value": "810007",
        "label": "九龍城區",
        "isLeaf": true
      },
      {
        "value": "810008",
        "label": "黃大仙區",
        "isLeaf": true
      },
      {
        "value": "810009",
        "label": "觀塘區",
        "isLeaf": true
      },
      {
        "value": "810010",
        "label": "荃灣區",
        "isLeaf": true
      },
      {
        "value": "810011",
        "label": "屯門區",
        "isLeaf": true
      },
      {
        "value": "810012",
        "label": "元朗區",
        "isLeaf": true
      },
      {
        "value": "810013",
        "label": "北區",
        "isLeaf": true
      },
      {
        "value": "810014",
        "label": "大埔區",
        "isLeaf": true
      },
      {
        "value": "810015",
        "label": "西貢區",
        "isLeaf": true
      },
      {
        "value": "810016",
        "label": "沙田區",
        "isLeaf": true
      },
      {
        "value": "810017",
        "label": "葵青區",
        "isLeaf": true
      },
      {
        "value": "810018",
        "label": "離島區",
        "isLeaf": true
      }
    ]
  },
  {
    "value": "820000",
    "label": "澳门特别行政区",
    "children": [
      {
        "value": "820001",
        "label": "花地瑪堂區",
        "isLeaf": true
      },
      {
        "value": "820002",
        "label": "花王堂區",
        "isLeaf": true
      },
      {
        "value": "820003",
        "label": "望德堂區",
        "isLeaf": true
      },
      {
        "value": "820004",
        "label": "大堂區",
        "isLeaf": true
      },
      {
        "value": "820005",
        "label": "風順堂區",
        "isLeaf": true
      },
      {
        "value": "820006",
        "label": "嘉模堂區",
        "isLeaf": true
      },
      {
        "value": "820007",
        "label": "路氹填海區",
        "isLeaf": true
      },
      {
        "value": "820008",
        "label": "聖方濟各堂區",
        "isLeaf": true
      }
    ]
  }
];

/**
 * 浙江省子树 (省 → 市 → 区 → 镇/街). 业务只覆盖浙江省客户时, 用它做级联数据源, 避免
 * 误选外省. 老数据若存了外省地址, 编辑时级联会找不到节点, 此时清空 location 字段即可.
 * 此处追加由 generate-divisions.cjs 维护, 重新生成会保留.
 */
export const ZHEJIANG_DIVISIONS: DivisionNode[] = (() => {
  const zj = DIVISIONS.find((n) => n.label === "浙江省");
  return zj ? [zj] : [];
})();
