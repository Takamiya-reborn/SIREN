// profile.json（档案页词条按钮）烘焙（平台无关）。语义对齐游戏舰船档案页
// （ShipProfileScene → ShipProfileInformationPage）：按钮清单从全局词条表 character_voice
// 出发，按 per-skin 台词数据（ship_skin_words / ship_skin_words_extra）筛选——不是从模型
// 动作组出发。滤网照搬 AssistantInfo.GetCVListForProfile 的 L2D 分支与
// ShipWordHelper.GetCVList 的白名单分支，按钮显隐照搬 ShipProfileCvBtn.Update：
//   L2D 形态：isDisableSpecialClick / unlock_condition[0] < 0 / l2d_action == "" /
//     get 门控（GetSkinShowAble）/ sp_trans_l2d == 1 仅 spine_use_live2d == 1 收录
//     （sp == 0 与 nil 恒收录）；按钮层再裁无词的 main_N（非 main 除 uc 外恒显）
//   非 L2D 形态：只滤 isDisableSpecialClick 与 unlock_condition[0] < 0，按钮层裁无词条目
// 台词存在性按本皮肤词表优先、默认皮肤词表回退（GetWordAndCV 同语义）；words_extra 只查
// 本皮肤（ExistExCv / GetMainSceneWordCnt 直查 skinId，无回退）。解锁类门控全部放开：
// 好感度/誓约/蓝图/META 查看器一律视为满档，AB 实验屏蔽的特殊触摸与立绘展示门控的获取词
// 也照常收录；只有 unlock_condition 为 -1（永不显示，如战场互动 link1~6）保留隐藏，与游戏一致。

import {
  LUA_WORDS_EXTRA_RE,
  LUA_WORDS_RE,
  findDefaultSkinId,
  readCharacterVoice,
  readTableById,
  tierText,
} from "../../lua/lua.js";
import { resolveSkinRef } from "./l2dBake.js";

// 从规范 Lua 文本烘焙 profile.json 内容对象。skinRef 是皮肤 id 或 painting 名。
// sources 需含 shipSkinTemplate / characterVoice / skinWords / skinWordsExtra（文本）。
// 返回 { skin_id, painting, ship_group, entries }；entries 是档案页按钮的有序清单：
//   { key, label, action, ex, fallback, diff, mainEx }
//   - ex: 差分 Ex 按钮（游戏 ShipProfileExCvBtn），action 指向 <l2d_action>_ex，
//     模型缺 _ex 动作组时由前端回落 fallback 基础动作（游戏 checkActionExist 同语义）
//   - diff: 差分标记（游戏 tag_diff，ExistDifferentWord：非默认皮肤且本皮肤写了该词）
//   - mainEx: 好感度追加主界面词（游戏 AddMainExBtn，插在普通触摸按钮之前）
export function bakeProfileFromSources(sources, skinRef, log) {
  return bakeProfileVariant(sources, skinRef, { plain: false });
}

// 非 L2D 白名单变体（静态立绘形态用）：游戏档案页非 L2D 路径（ShipWordHelper.GetCVList）
// 是全词条白名单——只滤 unlock_condition[1] < 0 与 touch2 屏蔽（查看器放开），不查
// l2d_action 空与 sp_trans 分支。动作名仍取 l2d_action 仅供前端显示，静态形态无可播
// 动作，点击 no-op（游戏静态查看同款行为）
export function bakePlainProfileFromSources(sources, skinRef, log) {
  return bakeProfileVariant(sources, skinRef, { plain: true });
}

function bakeProfileVariant(sources, skinRef, { plain }) {
  if (!sources.characterVoice || !sources.skinWords)
    throw new Error("缺少 character_voice / ship_skin_words 数据源");
  const { skinId, painting, template } = resolveSkinRef(
    sources.shipSkinTemplate,
    skinRef,
  );
  const voiceList = readCharacterVoice(sources.characterVoice);
  const defaultSkinId =
    findDefaultSkinId(sources.shipSkinTemplate, template.ship_group) ?? skinId;
  // 台词存在性：本皮肤词表优先，缺词回退默认皮肤词表（GetWordAndCV 的
  // setmetatable __index 回退同语义）；差分词与 Ex 词只认本皮肤词表
  const ownWords =
    readTableById(sources.skinWords, LUA_WORDS_RE, skinId) ?? {};
  const fallbackWords =
    readTableById(sources.skinWords, LUA_WORDS_RE, defaultSkinId) ?? {};
  const ownExtra =
    (sources.skinWordsExtra &&
      readTableById(sources.skinWordsExtra, LUA_WORDS_EXTRA_RE, skinId)) ||
    {};

  const isDefault = skinId === defaultSkinId;
  const spineUseL2d = template.spine_use_live2d === 1;
  // 默认皮肤 words_extra（差分角标的对比侧）：ExistDifferentExWord / ExistDifferentMainExWord
  // 把本皮肤差分词与默认皮肤差分词对比（ShipWordHelper 双 GetWordAndCV + 比较），words_extra
  // 不回退 → 默认侧缺词 = 有差分；两侧都有词时文本不同才出角标
  const defaultExtra =
    (sources.skinWordsExtra &&
      readTableById(sources.skinWordsExtra, LUA_WORDS_EXTRA_RE, defaultSkinId)) ||
    {};
  // 本皮肤词表非空字段（差分标记与 Ex 判据）
  const hasOwnWord = (key) => {
    const v = ownWords[key];
    return typeof v === "string" && v !== "" && v !== "nil";
  };
  // 按钮词文本：本皮肤缺词时回退默认皮肤（都缺返回 null）
  const wordText = (key) => {
    if (hasOwnWord(key)) return String(ownWords[key]);
    const v = fallbackWords[key];
    return typeof v === "string" && v !== "" && v !== "nil"
      ? String(v)
      : null;
  };
  const hasWord = (key) => wordText(key) !== null;
  // main 按槽位拆条：词文本按 | 分段，空段不计（textContent 取第 N 段，缺段 = 无词）
  const mainSegments = (wordText("main") ?? "").split("|");
  const mainTextAt = (slot) => {
    const seg = mainSegments[slot - 1];
    return typeof seg === "string" && seg !== "" ? seg : null;
  };
  // words_extra.main = 主界面差分词（ ExistDifferentExWord 对比侧；段位对齐基础 main 槽位）；
  // words_extra.main_extra = 好感度解锁追加段（GetMainSceneWordCnt 计入）
  const extraMain = tierText(ownExtra.main)
    .split("|")
    .filter((s) => s !== "");
  const mainExtra = tierText(ownExtra.main_extra)
    .split("|")
    .filter((s) => s !== "");
  const defaultExtraMain = tierText(defaultExtra.main)
    .split("|")
    .filter((s) => s !== "");
  const defaultMainExtra = tierText(defaultExtra.main_extra)
    .split("|")
    .filter((s) => s !== "");

  // 差分角标（ExistDifferentWord：本皮肤写了该词，main 按槽位拆段）
  const diffMark = (key) => !isDefault && hasOwnWord(key);
  const ownMainDiffAt = (slot) => {
    const seg = String(ownWords.main ?? "").split("|")[slot - 1];
    return typeof seg === "string" && seg !== "";
  };

  // 按钮清单（有序，profile_index 升序 = 游戏 UpdateCvList 同序）
  const entries = [];
  let mainInserted = false;
  for (const voice of voiceList) {
    // 好感度追加主界面词：插在普通触摸按钮（touch，profile_index 11）之前
    if (!mainInserted && voice.profile_index >= 11 && mainExtra.length) {
      const base = mainSegments.filter((s) => s !== "").length;
      for (let n = 0; n < mainExtra.length; n++) {
        const slot = base + n + 1;
        const fallbackVoice = voiceList.find((v) => v.key === `main${slot}`);
        entries.push({
          key: `main_${slot}`,
          label: `主界面${slot}Ex`,
          // 主界面 Ex 按钮的游戏动作：character_voice.mainN 的 l2d_action，超出
          // 词条表范围时按 ShipProfileMainExCvBtn 回退 main_3
          action: fallbackVoice?.l2d_action || "main_3",
          ex: true,
          fallback: null,
          // 角标 = 本皮肤 main_extra 追加段与默认皮肤不同（ExistDifferentMainExWord
          // 满好感档对比，两侧同文本则无角标）
          diff:
            !isDefault &&
            mainExtra[n] !== (defaultMainExtra[n] ?? ""),
          mainEx: true,
        });
      }
      mainInserted = true;
    }

    if (voice.unlock_condition[0] < 0) continue;
    // L2D 滤网独有：空 l2d_action 在档案页不出按钮；sp_trans_l2d == 1 的词条
    // （detail/feeling/battle 族）只在 spine_use_live2d == 1（混合形态）收录，
    // sp == 0 与 nil 恒收录。白名单变体两道全免
    if (!plain && (!voice.l2d_action || voice.l2d_action === "")) continue;
    if (!plain) {
      const sp = voice.sp_trans_l2d;
      if (sp === 1 && !spineUseL2d) continue;
      if (sp !== 0 && sp !== 1 && sp != null) continue;
    }

    const mainSlot =
      voice.key.startsWith("main") && /^main(\d+)$/.exec(voice.key)
        ? parseInt(voice.key.slice(4))
        : null;
    // 按钮层无词裁剪（ShipProfileCvBtn.Update）：无词的 main_N 两形态都藏，
    // 非 main 词条只在非 L2D 形态按无词隐藏（L2D 形态除 uc 外恒显）
    if (mainSlot !== null && mainTextAt(mainSlot) === null) continue;
    if (plain && mainSlot === null && !hasWord(voice.key)) continue;

    const diff =
      mainSlot !== null ? !isDefault && ownMainDiffAt(mainSlot) : diffMark(voice.key);
    entries.push({
      key: voice.key,
      label: String(voice.voice_name ?? voice.key),
      action: voice.l2d_action,
      ex: false,
      fallback: null,
      diff,
      mainEx: false,
    });

    // 差分 Ex 按钮：words_extra 里该词条有差分词就出（main 看 words_extra.main 的
    // 第 N 段，差分词槽位对齐基础 main；角标 = 本皮肤差分词与默认皮肤不同）
    const ownExtraText = (slot) =>
      slot !== null ? (extraMain[slot - 1] ?? "") : tierText(ownExtra[voice.key]);
    const defaultExtraText = (slot) =>
      slot !== null
        ? (defaultExtraMain[slot - 1] ?? "")
        : tierText(defaultExtra[voice.key]);
    const hasExtra = ownExtraText(mainSlot) !== "";
    if (!hasExtra) continue;
    entries.push({
      key: `${voice.key}_ex`,
      label: `${voice.voice_name ?? voice.key}Ex`,
      action: `${voice.l2d_action}_ex`,
      ex: true,
      fallback: voice.l2d_action,
      diff:
        !isDefault && ownExtraText(mainSlot) !== defaultExtraText(mainSlot),
      mainEx: false,
    });
  }

  return {
    skin_id: skinId,
    painting,
    ship_group: template.ship_group,
    entries,
  };
}
