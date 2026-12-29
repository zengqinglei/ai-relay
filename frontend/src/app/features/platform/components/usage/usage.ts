import {translateObjectSignal} from '@jsverse/transloco';
import {ChangeDetectionStrategy,Component,computed,effect,inject} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import {TranslocoDirective,translateSignal} from '@jsverse/transloco';
import {NgIcon,provideIcons} from '@ng-icons/core';
import {lucideChartColumn,lucideRefreshCw,lucideEye} from '@ng-icons/lucide';
import {HlmBadge} from '@spartan-ng/helm/badge';
import {HlmButton} from '@spartan-ng/helm/button';
import {HlmInput} from '@spartan-ng/helm/input';
import {HlmTooltipImports} from '@spartan-ng/helm/tooltip';
import {ColumnDef} from '@tanstack/angular-table';
import {PageHeader} from '../../../../core/components/page-header/page-header';
import {RelayTable} from '../../../../core/components/relay-table/relay-table';
import {LayoutService} from '../../../../core/services/layout-service';
import {AccountPreferencesService} from '../../../../core/services/account-preferences-service';
import {ListFilterReset} from '../../../../shared/components/list-filter-reset/list-filter-reset';
import {StatusSegmentFilter} from '../../../../shared/components/status-segment-filter/status-segment-filter';
import {ColumnValue} from '../../../../shared/directives/column-value';
import {ToolbarFit} from '../../../../shared/directives/toolbar-fit';
import {AppDate} from '../../../../shared/pipes/app-date-pipe';
import {AppNumber} from '../../../../shared/pipes/app-number-pipe';
import {columnType} from '../../../../shared/utils/table-column-meta';
import {AppTableFeatures} from '../../../../shared/utils/table-features';
import {injectRelayList} from '../../utils/relay-list';
import {UsageRecordOutputDto} from '../../dtos/usage.dto';
import {UsageRecordService} from '../../services/relay-service';
import {toSignal} from '@angular/core/rxjs-interop';
import {of,catchError,map,switchMap,startWith,distinctUntilChanged} from 'rxjs';
import {HlmSheetImports} from '@spartan-ng/helm/sheet';
import {FacetedFilter} from '../../../../shared/components/faceted-filter/faceted-filter';
import {providers,authMethods} from '../../dtos/account-token.dto';

import {HlmDateRangeInput,HlmDateRangePicker} from '@spartan-ng/helm/date-picker';
import {dateRangeFromQuery,dateRangeToQuery,dateRangeFormatter,dateRangeParser,validTimeRange} from '../../../../shared/utils/date-range-query';
import {ProviderGroupService} from '../../services/relay-service';


@Component({selector:'app-usage',imports:[PageHeader,RelayTable,TranslocoDirective,NgIcon,HlmBadge,HlmButton,HlmInput,...HlmTooltipImports,ListFilterReset,StatusSegmentFilter,ColumnValue,ToolbarFit,AppDate,AppNumber,FacetedFilter,...HlmSheetImports,HlmDateRangePicker,HlmDateRangeInput],providers:[provideIcons({lucideChartColumn,lucideRefreshCw,lucideEye})],templateUrl:'./usage.html',changeDetection:ChangeDetectionStrategy.OnPush})
export class UsageRecords{
 private readonly service=inject(UsageRecordService);
 protected readonly enumNames=translateObjectSignal<Record<string,string>>('relay.labels');
 private readonly route=inject(ActivatedRoute);
 private readonly layout=inject(LayoutService);
 protected readonly mine=this.route.snapshot.data['mine']===true;
 protected readonly preferences=inject(AccountPreferencesService);
 protected readonly locale=this.preferences.displayLocale;
 protected readonly zone=this.preferences.timeZone;
 protected readonly list=injectRelayList(p=>{
 const keyword=p.get('keyword')?.trim();
 const provider=providers.find(v=>v===p.get('provider')); 
 const authMethod=authMethods.find(a=>a===p.get('authMethod'));
 const range=validTimeRange(p.get('startTime'),p.get('endTime'));
 return {...(keyword?{keyword}:{}),...(this.mine?{onlyCurrentUser:true}:{}),
 ...(provider?{provider}:{}),
 ...range,...(authMethod?{authMethod}:{}),...(p.get('providerGroupId')?{providerGroupId:p.get('providerGroupId')!}:{}),...(p.get('sessionId')?{sessionId:p.get('sessionId')!}:{}),...(p.get('status')?{status:p.get('status')!}:{}),
 };
 },query=>this.service.list(query));
 protected readonly params=this.list.params;
 private readonly filters=["keyword","sessionId","status","provider","authMethod","providerGroupId","startTime","endTime"];
 protected readonly filtered=computed(()=>this.filters.some(key=>this.params().has(key)));
 protected reset(){this.list.navigate({...Object.fromEntries(this.filters.map(k=>[k,null])),page:1});}
 protected readonly labels:Record<string,string>={model:'usage.model',status:'usage.status',name:'usage.name',tokens:'usage.tokens',cost:'usage.cost',duration:'usage.duration',time:'usage.time'};
 protected readonly columns:ColumnDef<AppTableFeatures,UsageRecordOutputDto>[]=[
 {id:'model',...columnType('title',{priority:'secondary',detail:true})},
{id:'status',...columnType('status',{priority:'primary',detail:true})},
{id:'name',...columnType('text',{priority:'secondary',detail:true})},
{id:'tokens',...columnType('count',{priority:'secondary',detail:true})},
{id:'cost',...columnType('amount',{priority:'tertiary',detail:true})},
{id:'duration',...columnType('metric',{priority:'tertiary',detail:true})},
{id:'time',...columnType('datetime',{priority:'secondary',detail:true})},
 {id:'actions',...columnType('actions',{slots:1})}
 ];
 constructor(){
 const title=translateSignal(this.mine?'usage.mine':'usage.title',{},{scope:'usage'});
 effect(()=>this.layout.title.set(title()));
 }
 protected readonly providers=computed(()=>providers.map(value=>({value,label:this.enumNames()[value]??''})));
 
 
 
 protected readonly methods=computed(()=>authMethods.map(value=>({value,label:this.enumNames()[value]??''})));
 protected readonly groups=toSignal(inject(ProviderGroupService).visible().pipe(map(groups=>groups.map(g=>({label:g.name,value:g.id}))),catchError(()=>of([]))),{initialValue:[]});
 protected readonly selectedRange=computed(()=>dateRangeFromQuery(this.params().get('startTime'),this.params().get('endTime'),this.zone()));
 protected readonly formatRange=computed(()=>dateRangeFormatter(this.locale()));
 protected readonly parseRangeInput=computed(()=>dateRangeParser(this.locale()));
 protected onRangeChange(range:[Date,Date]|null){this.list.navigate({...dateRangeToQuery(range,this.zone()),page:1});}
 protected readonly row=computed(()=>this.list.rows().find(r=>r.id===this.params().get('detail')));
 protected readonly detail=toSignal(this.route.queryParamMap.pipe(map(p=>p.get('detail')),distinctUntilChanged(),switchMap(id=>id?this.service.detail(id).pipe(startWith(undefined),catchError(()=>of(null))):of(null))));
 
}
