/**
 * 嵌套 clip 剔除（官方 spine 运行时语义的补齐）：SkeletonClipping.clipStart 在已有
 * clip 激活期间对再起的 clip 直接忽略（clipEndSlot 非空即返回 -1），裁剪不可嵌套。
 * pixi-spine 4.1 的遮罩装配没有这条守卫——绘制序里后到的 clip 会抢走遮罩容器，被
 * 收纳的槽位改按内层多边形裁剪。当内层多边形挂在另一张脸的骨骼上（如
 * suweiaitongmeng_4 的 zuoyan2/youyan_13，其加权骨骼所属的头部泊在画面外）时，眼珠
 * 等被裁空。本模块按静帧绘制序剔除"激活期内再起"的 clip 皮肤条目，对齐官方静帧行为。
 * 纯函数，不依赖 pixi（clippingType 由调用方传 AttachmentType.Clipping）。
 */

/** 按绘制序剔除嵌套 clip 皮肤条目。spineData = pixi-spine SkeletonData（skins[].attachments
 * 按 slotIndex 分桶的 name->attachment 对象）；clippingType = AttachmentType.Clipping。
 * clip 的覆盖区间为 (起始槽, 结束槽)，结束槽到达即失效；返回剔除的 {slot, name} 清单。 */
export function pruneNestedClips(spineData, clippingType) {
  const pruned = [];
  for (const skin of spineData.skins) {
    let activeEnd = null;
    for (let i = 0; i < spineData.slots.length; i++) {
      if (activeEnd != null && i >= activeEnd) activeEnd = null;
      const atts = skin.attachments[i];
      if (!atts) continue;
      for (const name of Object.keys(atts)) {
        const att = atts[name];
        if (att?.type !== clippingType) continue;
        if (activeEnd != null) {
          delete atts[name];
          pruned.push({ skin: skin.name, slot: i, name });
        } else {
          // 无结束槽的 clip 覆盖到骨架末尾
          activeEnd = att.endSlot?.index ?? spineData.slots.length;
        }
      }
    }
  }
  return pruned;
}
