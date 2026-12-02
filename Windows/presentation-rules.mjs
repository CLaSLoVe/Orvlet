const decorate=/(?:show|display|style|layout|theme|format|label|unit|first|last|top|bottom|chart|table|colors?|use|arrange|include|hide|prefer|用|显示|展示|布局|样式|风格|颜色|表格|图表|单位|排在|放在|省略|隐藏)/iu;
export function requestedRule(prompt) {
  const text=prompt.trim().replace(/^(?:(?:please )?remember (?:that |to )?|(?:我希望|希望|我要|请帮我|请记住[，,：:]?\s*))/iu,'').replace(/[.!。！]+$/u,'');
  const all=/^(?:for (?:all|every|future) (?:cards?|interfaces?)[,，: ]+|(?:以后|今后|默认)?(?:所有|每张)(?:卡片|界面)(?:都|要|请|，|,|：|:|\s)*)(.+)$/iu.exec(text);
  if(all && all[1].length<=500 && decorate.test(all[1]))return {subject:'All cards',instruction:all[1].trim()};
  const patterns=[
    /^(?:please )?(?:for (?:all |every |future )?|(?:always|from now on)[, ]+for (?:all )?)(.+?) (?:cards?|interfaces?)[,:， ]+(.+)$/iu,
    /^(?:always|from now on[, ]+|by default[, ]+)\s*(.+?)\s+(?:on|in|for)\s+(?:all |every |future )?(.+?)\s+(?:cards?|interfaces?)$/iu,
    /^(?:(?:请)?(?:记住[，,:：]?\s*)?(?:以后|今后|往后|默认|所有|各个|每个|每张|每种))\s*(?:的|所有|每个|每张)?\s*(.+?)(?:卡片|卡|界面)(?:默认|都|一律|请|要|上|中|里|，|,|：|:|\s)*(.+)$/u,
  ];
  for(const [i,re] of patterns.entries()) {
    const match=re.exec(text);
    if(!match)continue;
    const subject=match[i===1?2:1].trim(), instruction=match[i===1?1:2].trim();
    if(subject.length<=120 && !/\b(?:this|that|selected|current|only)\b|这[个张类]?卡|这张|这个|当前|选中|那张|那个/iu.test(subject) && instruction.length<=500 && decorate.test(instruction) &&
      (i!==0 || /all |every |future |always|from now on/iu.test(text)))return {subject,instruction};
  }
}

export function nativePresentation(spec,prompt,rules=[]) {
  const category={weather:/weather|forecast|天气|气象/iu,clock:/clock|time zone|时钟|时区/iu}[spec.kind];
  if(!category)return spec;
  const units=spec.kind==='weather'
    ? [['F',/fahrenheit|华氏|°F\b/iu],['C',/celsius|centigrade|摄氏|°C\b/iu]]
    : [['24h',/24\s*(?:-?hour|h\b|小时)/iu],['12h',/12\s*(?:-?hour|h\b|小时)/iu]];
  if(units.some(([,pattern])=>pattern.test(prompt)))return spec;
  const rule=rules.findLast(r=>category.test(r.subject)||r.subject==='All cards');
  const matches=units.filter(([,pattern])=>pattern.test(rule?.instruction || ''));
  return matches.length===1 ? {...spec,[spec.kind==='weather'?'unit':'hourStyle']:matches[0][0]} : spec;
}
