// profile.json（档案页词条按钮）烘焙单测：滤网五道（-1 隐藏 / l2d_action 空 /
// sp_trans_l2d == 1 仅混合形态收录）、main 无词按钮层裁剪、好感度追加段 MainEx
// 插位与动作回退、差分 Ex 按钮、差分标记、台词数据回退默认皮肤、profile_index 排序。
// 全部合成 Lua 快照文本，不依赖真资产。
import { suite } from "../helpers/suite.mjs";
import { bakeProfileFromSources } from "../../extract/l2d/profileBake.js";
import { bakeSpineProfile } from "../../extract/spine/expression.js";

const { eq, section, finish } = suite("profile bake");

// 合成 character_voice：profile_index 故意乱序，覆盖排序；unlock 模拟 l2d_action 空；
// link1 模拟 -1 永不显示；battle/feeling1 模拟 sp_trans_l2d 战斗状态族
const VOICE = `
pg = pg or {}
pg.character_voice = rawget(pg, "character_voice") or setmetatable({__name = "character_voice"}, confNEO)
pg.character_voice.all = {
	"touch",
	"battle",
	"unlock",
	"touch2",
	"headtouch",
	"link1",
	"feeling1",
	"main1",
	"main2",
	"main3",
	"main4",
}
pg.base = pg.base or {}
pg.base.character_voice = {}

(function ()
	pg.base.character_voice.touch = {
		voice_name = "普通触摸",
		key = "touch",
		profile_index = 11,
		sp_trans_l2d = 0,
		l2d_action = "touch_body",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.battle = {
		voice_name = "旗舰开战",
		key = "battle",
		profile_index = 26,
		sp_trans_l2d = 1,
		l2d_action = "battle",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.unlock = {
		voice_name = "获取",
		key = "unlock",
		profile_index = 1,
		sp_trans_l2d = 1,
		l2d_action = "",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.touch2 = {
		voice_name = "特殊触摸",
		key = "touch2",
		profile_index = 12,
		sp_trans_l2d = 0,
		l2d_action = "touch_special",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.headtouch = {
		voice_name = "摸头",
		key = "headtouch",
		profile_index = 13,
		sp_trans_l2d = 0,
		l2d_action = "touch_head",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.link1 = {
		voice_name = "战场互动1",
		key = "link1",
		profile_index = 31,
		sp_trans_l2d = 0,
		l2d_action = "link1",
		unlock_condition = { -1, 0 }
	}
	pg.base.character_voice.feeling1 = {
		voice_name = "失望",
		key = "feeling1",
		profile_index = 18,
		sp_trans_l2d = 1,
		l2d_action = "feeling1",
		unlock_condition = { 1, 3100 }
	}
	pg.base.character_voice.main1 = {
		voice_name = "主界面1",
		key = "main1",
		profile_index = 4,
		sp_trans_l2d = 0,
		l2d_action = "main_1",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.main2 = {
		voice_name = "主界面2",
		key = "main2",
		profile_index = 5,
		sp_trans_l2d = 0,
		l2d_action = "main_2",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.main3 = {
		voice_name = "主界面3",
		key = "main3",
		profile_index = 6,
		sp_trans_l2d = 0,
		l2d_action = "main_3",
		unlock_condition = { 0, 0 }
	}
	pg.base.character_voice.main4 = {
		voice_name = "主界面4",
		key = "main4",
		profile_index = 7,
		sp_trans_l2d = 0,
		l2d_action = "main_4",
		unlock_condition = { 0, 0 }
	}
end)()
`;

// 合成 ship_skin_template：同舰组两皮肤——100001 是默认皮肤（skin_type -1），
// 100002 是目标皮肤；100003 是混合形态皮肤（spine_use_live2d 1）
const TEMPLATE = `
_G.pg.base.ship_skin_template[100001] = {
	id = 100001,
	painting = "default_skin",
	ship_group = 20101,
	skin_type = -1,
	spine_use_live2d = 0
}
_G.pg.base.ship_skin_template[100002] = {
	id = 100002,
	painting = "target_skin",
	ship_group = 20101,
	skin_type = 3,
	spine_use_live2d = 0
}
_G.pg.base.ship_skin_template[100003] = {
	id = 100003,
	painting = "hybrid_skin",
	ship_group = 20101,
	skin_type = 3,
	spine_use_live2d = 1
}
`;

// 台词数据：默认皮肤 3 段主界面词；目标皮肤 2 段 + 特殊触摸差分词
const WORDS = `
_G.pg.base.ship_skin_words[100001] = {
	main = "默认主界面词一|默认主界面词二|默认主界面词三",
	touch = "默认普通触摸",
	touch2 = "默认特殊触摸",
	headtouch = ""
}
_G.pg.base.ship_skin_words[100002] = {
	main = "目标主界面词一|目标主界面词二",
	touch = "目标普通触摸",
	touch2 = "",
	headtouch = "目标摸头"
}
_G.pg.base.ship_skin_words[100003] = {
	main = "混合主界面词一",
	touch = "混合普通触摸",
	touch2 = "",
	headtouch = ""
}
`;

// 差分词：目标皮肤有 摸头 差分与 好感度追加主界面词两段；混合皮肤只有追加段
const EXTRA = `
	pg.base.ship_skin_words_extra[100002] = {
		main_extra = {
			{
				1100,
				"追加主界面词三|追加主界面词四"
			}
		},
		headtouch = {
			{
				100,
				"目标摸头差分"
			}
		}
	}
	pg.base.ship_skin_words_extra[100003] = {
		main_extra = {
			{
				100,
				"混合追加主界面词二"
			}
		}
	}
`;

const SOURCES = {
  shipSkinTemplate: TEMPLATE,
  characterVoice: VOICE,
  skinWords: WORDS,
  skinWordsExtra: EXTRA,
};

const labels = (entries) => entries.map((e) => e.label).join(" | ");

section("滤网与排序");
{
  const p = bakeProfileFromSources(SOURCES, "target_skin", {
    info() {},
    warn() {},
  });
  eq("皮肤 id 与舰组解析", `${p.skin_id}/${p.ship_group}`, "100002/20101");
  // 期望序（profile_index 排序后）：主界面1/2（词表 2 段，3/4 无词按钮层裁掉）→
  // 主界面3Ex/4Ex（好感度追加段，插在普通触摸之前）→ 普通触摸 → 特殊触摸 →
  // 摸头+摸头Ex；旗舰开战/失望（sp_trans_l2d = 1）在纯 L2D 皮肤
  //（spine_use_live2d 0）藏；获取（l2d_action 空）与 战场互动1（-1）不出现
  eq(
    "词条顺序与滤网",
    labels(p.entries),
    "主界面1 | 主界面2 | 主界面3Ex | 主界面4Ex | 普通触摸 | 特殊触摸 | 摸头 | 摸头Ex",
  );
}

section("差分 Ex 与差分标记");
{
  const p = bakeProfileFromSources(SOURCES, "target_skin", {
    info() {},
    warn() {},
  });
  const ex = p.entries.find((e) => e.label === "摸头Ex");
  eq("Ex 动作指向 _ex 且回落基础动作", `${ex.action}/${ex.fallback}`, "touch_head_ex/touch_head");
  eq("本皮肤写了词条 → 差分标记", p.entries.find((e) => e.label === "摸头").diff, true);
  eq("词条为空的皮肤（特殊触摸）无差分标记", p.entries.find((e) => e.label === "特殊触摸").diff, false);
  eq("无差分词的词条不出 Ex 按钮", p.entries.some((e) => e.label === "普通触摸Ex"), false);
}

section("好感度追加段 MainEx");
{
  const p = bakeProfileFromSources(SOURCES, "target_skin", {
    info() {},
    warn() {},
  });
  // main_extra 两段追加在基础 2 段之后：主界面3Ex（词条表 main3 → main_3）、
  // 主界面4Ex（词条表 main4 → main_4），插在普通触摸（profile_index 11）之前
  const mainEx = p.entries.filter((e) => e.mainEx);
  eq("追加段按钮名", mainEx.map((e) => e.label).join("|"), "主界面3Ex|主界面4Ex");
  eq("追加段动作", mainEx.map((e) => e.action).join("|"), "main_3|main_4");
  const touch = p.entries.findIndex((e) => e.label === "普通触摸");
  eq("插位在普通触摸之前", p.entries.findIndex((e) => e.mainEx) < touch, true);
}

section("追加段动作回退 main_3");
{
  // 追加段落到词条表没有的槽位（main5 无条目）时按 ShipProfileMainExCvBtn 回退 main_3
  const sources = {
    ...SOURCES,
    skinWordsExtra: EXTRA.replace("追加主界面词三|追加主界面词四", "追三|追四|追五"),
  };
  const p = bakeProfileFromSources(sources, "target_skin", {
    info() {},
    warn() {},
  });
  const ex5 = p.entries.find((e) => e.label === "主界面5Ex");
  eq("槽位超出词条表 → 动作回退 main_3", ex5?.action, "main_3");
}

section("混合形态 sp 滤网");
{
  const p = bakeProfileFromSources(SOURCES, "hybrid_skin", {
    info() {},
    warn() {},
  });
  // 游戏语义（GetCVListForProfile param = spine_use_live2d == 1）：混合形态收录
  // sp_trans_l2d = 1 的词条（失望/旗舰开战），sp_trans_l2d = 0 恒收录；
  // 主界面2 词表只有 1 段无词按钮层藏，主界面2Ex 由追加段补位（插在普通触摸之前）；
  // 获取（sp=1）仍被空 l2d_action 滤掉；摸头无差分词不出 Ex
  eq(
    "spine_use_live2d 皮肤收录战斗状态族",
    labels(p.entries),
    "主界面1 | 主界面2Ex | 普通触摸 | 特殊触摸 | 摸头 | 失望 | 旗舰开战",
  );
}

section("台词数据回退默认皮肤");
{
  // 皮肤自身没有 words 条目时按默认皮肤的台词计数（游戏 ShipWordHelper 同语义）
  const words = WORDS.replace(
    `_G.pg.base.ship_skin_words[100003] = {
	main = "混合主界面词一",
	touch = "混合普通触摸",
	touch2 = "",
	headtouch = ""
}`,
    "",
  );
  const p = bakeProfileFromSources({ ...SOURCES, skinWords: words }, "hybrid_skin", {
    info() {},
    warn() {},
  });
  // 回退计数的探针：混合形态藏 main 词条本体，但主界面 Ex 槽位号 = 回退词数（3 段）+ 1
  eq("回退默认皮肤词数", labels(p.entries).includes("主界面4Ex"), true);
}

section("差分标记对默认皮肤恒关");
{
  const p = bakeProfileFromSources(SOURCES, "default_skin", {
    info() {},
    warn() {},
  });
  eq("默认皮肤词条全部无差分标记", p.entries.every((e) => !e.diff), true);
}

section("spine 链 profile（白名单滤网 + Ex/差分对齐）");
{
  const p = bakeSpineProfile({
    characterVoiceText: VOICE,
    templateText: TEMPLATE,
    wordsText: WORDS,
    wordsExtraText: EXTRA,
    painting: "target_skin",
  });
  // spine = 非 L2D 白名单路径：battle/feeling1 不按 sp_trans 藏，但无词按钮层裁；
  // touch2 本皮肤词空回退默认皮肤词 → 显示；追加段插在普通触摸之前，动作落词条类别
  eq(
    "词条顺序与滤网",
    labels(p.entries),
    "主界面1 | 主界面2 | 主界面3Ex | 主界面4Ex | 普通触摸 | 特殊触摸 | 摸头 | 摸头Ex",
  );
  const ex = p.entries.find((e) => e.label === "摸头Ex");
  eq("Ex 动作落词条类别且回落基础", `${ex.action}/${ex.fallback}`, "headtouch_ex/headtouch");
  eq("追加段标记 ex + 差分对默认皮肤比文本", `${p.entries[2].ex}/${p.entries[2].diff}`, "true/true");
  // 差分标记只认本皮肤词表：特殊触摸本皮肤词空（回退默认词）→ 无角标；
  // main 按槽位（词表两段都有）→ 有角标
  eq("回退词显示但无差分标记", p.entries.find((e) => e.label === "特殊触摸").diff, false);
  eq("main 槽位差分标记", p.entries.find((e) => e.label === "主界面1").diff, true);
}

section("spine 链：本皮肤 extra 缺失不回退默认皮肤");
{
  // 游戏 ExistExCv/GetMainSceneWordCnt 直查 skinId：本皮肤 words_extra 为空 =
  // 无 Ex 按钮、无追加段（默认皮肤有也不出）
  const extra = EXTRA.replace(
    /\tpg\.base\.ship_skin_words_extra\[100002\] = \{[\s\S]*?\n\t\}/,
    "\tpg.base.ship_skin_words_extra[100002] = {\n\t}",
  );
  const p = bakeSpineProfile({
    characterVoiceText: VOICE,
    templateText: TEMPLATE,
    wordsText: WORDS,
    wordsExtraText: extra,
    painting: "target_skin",
  });
  eq("无本皮肤差分词不出 Ex 按钮", p.entries.some((e) => e.ex), false);
  eq("无本皮肤追加段不出 MainEx", p.entries.some((e) => e.mainEx), false);
}

finish();
