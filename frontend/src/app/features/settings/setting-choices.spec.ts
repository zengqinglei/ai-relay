import { SETTING_DEFINITIONS } from '../../../../_mock/data/settings';
import { SettingOutputDto } from '../../core/settings/setting.dto';
import {
  SETTING_DEPENDENCIES,
  SETTING_SECTIONS,
  SettingSectionDeclaration,
  timeZoneGroups,
  timeZoneMatches,
  timeZoneOffsetLabel,
  TimeZoneOption,
} from './setting-choices';
import { buildSettingTree, SettingRowNode } from './settings-page-state';

/**
 * 时区清单的合法性按能否渲染判定，不按 `Intl.supportedValuesOf('timeZone')` 过滤：它只列规范名，
 * 不含 `UTC`、`Asia/Kolkata` 等可用值。
 */
describe('time zone choices', () => {
  const groups = timeZoneGroups();
  const all: TimeZoneOption[] = groups.flatMap((group) => [...group.zones]);
  const find = (id: string) => all.find((zone) => zone.value === id);

  it('contains only zones that can actually be used for formatting', () => {
    expect(all.length).toBeGreaterThan(100);
    for (const zone of all) {
      expect(() =>
        new Intl.DateTimeFormat('en', { timeZone: zone.value }).format(new Date()),
      ).not.toThrow();
    }
  });

  // UTC 不在 supportedValuesOf 里，却是最常见的运维选择：它缺席就是个 bug。
  it('includes UTC', () => {
    expect(find('UTC')).toBeTruthy();
  });

  it('includes common regions and finds renamed zones by either spelling', () => {
    expect(find('Asia/Shanghai')).toBeTruthy();

    // 印度在多数运行时的规范名是 Asia/Calcutta，但人会去搜 Kolkata
    const india = all.find((zone) => /Calcutta|Kolkata/.test(zone.value));
    expect(india).toBeTruthy();
    expect(timeZoneMatches(india!, 'Kolkata')).toBe(true);
    expect(timeZoneMatches(india!, 'Calcutta')).toBe(true);
  });

  // 同一个时区列成两行，选哪个都一样，只会让人怀疑自己选错了。
  it('lists each time zone only once', () => {
    expect(all.length).toBe(new Set(all.map((zone) => zone.value)).size);
  });

  it('always includes the browser time zone and marks it', () => {
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const marked = all.filter((zone) => zone.isBrowser);

    expect(marked.length).toBe(1);
    expect(
      new Intl.DateTimeFormat('en', { timeZone: marked[0].value }).resolvedOptions().timeZone,
    ).toBe(new Intl.DateTimeFormat('en', { timeZone: browser }).resolvedOptions().timeZone);
  });

  it('returns non-empty groups sorted by region name', () => {
    expect(groups.length).toBeGreaterThan(1);
    for (const group of groups) {
      expect(group.zones.length).toBeGreaterThan(0);
    }
    expect(groups.map((group) => group.region)).toEqual(
      [...groups.map((group) => group.region)].sort((a, b) => a.localeCompare(b)),
    );
  });

  it('shows offsets in UTC notation and matches GMT notation in search', () => {
    const shanghai = find('Asia/Shanghai')!;

    expect(shanghai.offsetLabel).toBe('UTC+8');
    expect(timeZoneMatches(shanghai, 'UTC+8')).toBe(true);
    expect(timeZoneMatches(shanghai, 'GMT+8')).toBe(true);
  });

  // 零偏移与其他偏移同一形态；不是时区的文案（"跟随系统"之类占位）没有偏移
  it('writes the zero offset as UTC+0 and gives non-zones no offset', () => {
    expect(find('UTC')!.offsetLabel).toBe('UTC+0');
    expect(timeZoneMatches(find('UTC')!, 'GMT')).toBe(true);
    expect(timeZoneOffsetLabel('Asia/Tokyo')).toBe('UTC+9');
    expect(timeZoneOffsetLabel('Follows your system')).toBe('');
  });

  it('matches place names and full IANA names but not unrelated terms', () => {
    const shanghai = find('Asia/Shanghai')!;

    expect(timeZoneMatches(shanghai, 'shang')).toBe(true);
    expect(timeZoneMatches(shanghai, 'Asia/Shang')).toBe(true);
    expect(timeZoneMatches(shanghai, '  ')).toBe(true);
    expect(timeZoneMatches(shanghai, 'reykjavik')).toBe(false);
  });
});

/**
 * 分节声明（A2）对照全部系统设置（Mock 的设置定义与后端逐项一致）：带下级的一级设置都要登记成节，
 * 否则它会作为普通行与下级混排、关闭时也不收成标题行。外部登录按渠道自动分节，不登记。
 */
describe('SETTING_SECTIONS', () => {
  const systemTrees = (): SettingRowNode[][] => {
    const groups = new Map<string, SettingOutputDto[]>();
    for (const definition of SETTING_DEFINITIONS) {
      if (
        definition.group === 'ExternalLogin' ||
        !(definition.allowsTenantScope || definition.allowsHostScope)
      ) {
        continue;
      }
      const setting = {
        ...definition,
        isBoolean: definition.isBoolean ?? false,
      } as SettingOutputDto;
      groups.set(definition.group, [...(groups.get(definition.group) ?? []), setting]);
    }
    return [...groups.values()].map((settings) => buildSettingTree(settings, SETTING_DEPENDENCIES));
  };

  /** 有下级、却没有登记成节的一级设置。 */
  const unsectionedLeads = (declarations: readonly SettingSectionDeclaration[]): string[] => {
    const leads = new Set(declarations.flatMap((section) => (section.lead ? [section.lead] : [])));
    return systemTrees()
      .flat()
      .filter((node) => node.children.length > 0 && !leads.has(node.setting.name))
      .map((node) => node.setting.name);
  };

  it('registers every top-level setting that has settings under it as a section lead', () => {
    expect(unsectionedLeads(SETTING_SECTIONS)).toEqual([]);
  });

  // 判据能证伪：去掉一个已登记的一级设置，它就被报出来
  it('reports a lead that is left out of the declarations', () => {
    const lead = SETTING_SECTIONS.find((section) => section.lead)!.lead!;

    expect(unsectionedLeads(SETTING_SECTIONS.filter((section) => section.lead !== lead))).toEqual([
      lead,
    ]);
  });

  // 声明只认顶层行：一级设置要真有下级，成员不能是别的设置的下级（那样会被随上级显示，节里列不出来）
  it('declares leads with settings under them and members at the top level', () => {
    const topLevel = new Map(
      systemTrees()
        .flat()
        .map((node) => [node.setting.name, node]),
    );
    const known = new Set(SETTING_DEFINITIONS.map((definition) => definition.name));
    for (const { lead, members = [] } of SETTING_SECTIONS) {
      if (lead) {
        expect(topLevel.get(lead)?.children.length, lead).toBeGreaterThan(0);
      }
      for (const member of members) {
        expect(known.has(member), member).toBe(true);
        expect(topLevel.has(member), member).toBe(true);
      }
    }
  });
});
