// All bindings are values, never identifiers. The date predicate is on the indexed UTC timestamp.
// Pre-aggregate the selected range once, then operate on sessions and visitors. Nothing persists after the read.
const EVENTS = `with e as materialized (
  select e.id collate "C" as id, e.visitor_id collate "C" as visitor_id, e.session_id collate "C" as session_id, e.type, e.occurred_at, e.landing, e.utm_source, e.utm_medium,
    e.utm_campaign, e.referrer_host, e.path, e.product_id, e.quantity, e.detail, e.order_id,
    upper(e.currency_code) as currency_code, round(e.value::numeric * 100) as cents,
    e.ip_key, e.country, e.region, e.city,
    v.first_seen_at, v.session_count, v.device_type, v.browser, v.os,
    (e.type = 'purchase' and o.id is not null) as purchased
  from generate_series(?::timestamptz, ?::timestamptz - interval '1 microsecond', interval '7 days') window_start
  cross join lateral (
    select ev.id,ev.visitor_id,ev.session_id,ev.type,ev.occurred_at,ev.landing,ev.utm_source,ev.utm_medium,
      ev.utm_campaign,ev.referrer_host,ev.path,ev.product_id,ev.quantity,ev.detail,ev.order_id,ev.currency_code,ev.value,
      ev.ip_key,ev.country,ev.region,ev.city from visitor_event ev where ev.deleted_at is null and ev.occurred_at >= window_start
      and ev.occurred_at < least(window_start + interval '7 days', ?::timestamptz) offset 0
  ) e
  join visitor v on v.id = e.visitor_id and v.deleted_at is null
  left join "order" o on e.type = 'purchase' and o.id = e.order_id and o.deleted_at is null
    and o.status <> 'canceled' and not o.is_draft_order

), s as materialized (
  select visitor_id, session_id,
    coalesce((array_agg(coalesce(utm_source,referrer_host,'direct') order by occurred_at,id) filter(where landing))[1], 'unknown') as source,
    coalesce((array_agg(coalesce(utm_medium,case when referrer_host is not null then 'referral' else 'none' end) order by occurred_at,id) filter(where landing))[1], 'unknown') as medium,
    coalesce((array_agg(coalesce(utm_campaign,'none') order by occurred_at,id) filter(where landing))[1], 'unknown') as campaign,
    coalesce((array_agg(path order by occurred_at,id) filter(where landing))[1], 'unknown') as landing_page,
    (array_agg(ip_key order by occurred_at desc,id desc) filter(where ip_key is not null))[1] as ip_key,
    (array_agg(country order by occurred_at desc,id desc) filter(where country is not null))[1] as country,
    (array_agg(region order by occurred_at desc,id desc) filter(where region is not null))[1] as region,
    (array_agg(city order by occurred_at desc,id desc) filter(where city is not null))[1] as city,
    max(device_type) as device, max(browser) as browser, max(os) as os,
    bool_or(session_count > 1 or first_seen_at < ?) as is_returning,
    count(*) filter(where purchased)::int as purchases,
    string_agg(case type when 'product_view' then '1' when 'add_to_cart' then '2' when 'begin_checkout' then '3'
      when 'add_shipping_info' then '4' when 'add_payment_info' then '5' when 'purchase' then case when purchased then '6' else '' end else '' end,
      '' order by occurred_at,case type when 'product_view' then 1 when 'add_to_cart' then 2 when 'begin_checkout' then 3
      when 'add_shipping_info' then 4 when 'add_payment_info' then 5 when 'purchase' then 6 else 0 end,id) as steps
  from e where session_id is not null group by visitor_id,session_id
), v as materialized (
  select visitor_id, bool_or(purchased) as buyer, bool_or(session_count > 1 or first_seen_at < ?) as is_returning
  from e group by visitor_id
)`

export const OVERVIEW_SQL = `${EVENTS},
  network as materialized (
    select distinct on (e.visitor_id) e.visitor_id, i.is_vpn, i.is_proxy
    from e left join ip_info i on i.ip_key=e.ip_key and i.deleted_at is null and i.status='done'
    where e.ip_key is not null
    order by e.visitor_id,e.occurred_at desc,e.id desc
  ), dimensions as (
    select d.dimension collate "C" as dimension, d.label collate "C" as label, count(*)::int as sessions, count(distinct s.visitor_id)::int as visitors,
      sum(s.purchases)::int as purchases
    from s left join ip_info i on i.ip_key=s.ip_key and i.deleted_at is null and i.status='done'
    cross join lateral (values
      ('source',s.source),('medium',s.medium),('campaign',s.campaign),('landing_page',s.landing_page),
      ('device',coalesce(s.device,'unknown')),('browser',coalesce(s.browser,'unknown')),('os',coalesce(s.os,'unknown')),
      ('visitor_type',case when s.is_returning then 'returning' else 'new' end),
      ('country',coalesce(i.country,s.country,'unknown')),
      ('region',concat_ws(' / ',coalesce(i.country,s.country,'unknown'),coalesce(i.region,s.region,'unknown'))),
      ('city',concat_ws(' / ',coalesce(i.country,s.country,'unknown'),coalesce(i.region,s.region,'unknown'),coalesce(i.city,s.city,'unknown'))),
      ('asn',coalesce(i.asn,'unknown')),('carrier',coalesce(i.carrier_name,'unknown'))
    ) d(dimension,label) group by d.dimension collate "C",d.label collate "C"
  ), ranked as (
    select *, row_number() over(partition by dimension order by sessions desc,label) as rank from dimensions
  ), product_events as (
    select product_id, count(*) filter(where type='product_view')::int as views,
      coalesce(sum(quantity) filter(where type='add_to_cart'),0)::int as added
    from e where product_id is not null group by product_id
  ), bought as (
    select li.product_id, sum(oi.quantity)::float8 as bought
    from e join "order" o on o.id=e.order_id and e.purchased
    join order_item oi on oi.order_id=o.id and oi.version=o.version and oi.deleted_at is null
    join order_line_item li on li.id=oi.item_id and li.deleted_at is null
    where li.product_id is not null group by li.product_id
  ), products as (
    select coalesce(pe.product_id,b.product_id) as product_id,p.title,
      coalesce(pe.views,0) as views,coalesce(pe.added,0) as added,coalesce(b.bought,0) as bought
    from product_events pe full join bought b on b.product_id=pe.product_id
    left join product p on p.id=coalesce(pe.product_id,b.product_id) and p.deleted_at is null
  ), product_ranks as (
    select *, row_number() over(order by views desc,product_id) as view_rank,
      row_number() over(order by added desc,product_id) as added_rank,
      row_number() over(order by bought desc,product_id) as bought_rank from products
  )
select
  json_build_object('visitors',(select count(*)::int from v),'sessions',(select count(*)::int from s),
    'buyers',(select count(*)::int from v where buyer),'purchases',(select count(*)::int from e where purchased),
    'new_visitors',(select count(*)::int from v where not is_returning),'returning_visitors',(select count(*)::int from v where is_returning),
    'zero_searches',(select count(*)::int from e where type='search' and detail='0')) as totals,
  (select coalesce(json_agg(m order by currency),'[]') from (
    select coalesce(currency_code,'unknown') as currency,sum(cents)::bigint as cents,count(*)::int as orders from e where purchased group by currency_code
  ) m) as money,
  json_build_array(${[1, 2, 3, 4, 5, 6].map((n) => `(select count(distinct visitor_id)::int from s where steps ~ '${Array.from({ length: n }, (_, i) => i + 1).join(".*")}')`).join(",")}) as funnel_counts,
  (select coalesce(json_agg(d order by day),'[]') from (
    select to_char(occurred_at at time zone 'America/Los_Angeles','YYYY-MM-DD') collate "C" as day,
      count(distinct visitor_id)::int as visitors,count(distinct (visitor_id,session_id)) filter(where session_id is not null)::int as sessions,
      count(*) filter(where purchased)::int as purchases from e group by 1
  ) d) as daily,
  (select coalesce(json_agg(json_build_object('dimension',dimension,'label',label,'sessions',sessions,'visitors',visitors,'purchases',purchases) order by dimension,rank),'[]') from ranked where rank<=20) as breakdowns,
  (select coalesce(json_agg(json_build_object('product_id',product_id,'title',title,'views',views,'added',added,'bought',bought) order by views desc,product_id),'[]') from product_ranks where view_rank<=25 or added_rank<=25 or bought_rank<=25) as products,
  (select json_build_object('visitors',(select count(*)::int from v),'known',count(*) filter(where is_vpn is not null and is_proxy is not null)::int,
    'vpn',count(*) filter(where is_vpn is true)::int,'vpn_known',count(*) filter(where is_vpn is not null)::int,
    'proxy',count(*) filter(where is_proxy is true)::int,'proxy_known',count(*) filter(where is_proxy is not null)::int) from network) as network
`

/** No raw point, subject id or per-bin source count crosses this query boundary. */
export const VISITOR_MAP_SQL = `with seen as materialized (
  select e.visitor_id,
    (array_agg(e.ip_key order by e.occurred_at desc,e.id desc) filter(where e.ip_key is not null))[1] as ip_key
  from generate_series(?::timestamptz,?::timestamptz-interval '1 microsecond',interval '7 days') window_start
  cross join lateral (
    select ev.id,ev.visitor_id,ev.ip_key,ev.occurred_at,ev.type,ev.order_id from visitor_event ev
    where ev.deleted_at is null and ev.occurred_at>=window_start
      and ev.occurred_at<least(window_start+interval '7 days',?::timestamptz) offset 0
  ) e join visitor v on v.id=e.visitor_id and v.deleted_at is null
  where (?::text is null or coalesce(v.device_type,'unknown')=?::text)
  group by e.visitor_id
  having (?::text='all' or bool_or(e.type=?::text and (e.type <> 'purchase' or exists (
    select 1 from "order" o where o.id=e.order_id and o.deleted_at is null and o.status<>'canceled' and not o.is_draft_order))))
), points as (
  select s.visitor_id, coalesce(d.latitude,i.latitude) as lat,coalesce(d.longitude,i.longitude) as lon,
    case when d.latitude is not null then 'device' else 'ip' end as source
  from seen s
  left join lateral (
    select latitude,longitude from visitor_event d where d.visitor_id=s.visitor_id and d.type='device_location'
      and d.deleted_at is null and d.latitude between -90 and 90 and d.longitude>=-180 and d.longitude<180
    order by d.occurred_at desc,d.id desc limit 1
  ) d on true
  left join ip_info i on i.ip_key=s.ip_key and i.deleted_at is null and i.status='done'
    and not (coalesce(i.is_vpn,false) or coalesce(i.is_proxy,false) or coalesce(i.is_tor,false)
      or coalesce(i.is_relay,false) or coalesce(i.is_hosting,false))
), bins as materialized (
  select floor(lon::numeric*10)::int as x,floor(lat::numeric*10)::int as y,count(*)::int as count,
    count(*) filter(where source='device')::int as device,count(*) filter(where source='ip')::int as ip
  from points where lat between -90 and 90 and lon>=-180 and lon<180
  group by 1,2 having count(*)>=3
)
select (select coalesce(json_agg(json_build_object('x',x,'y',y,'count',count,'value',count) order by x,y),'[]') from bins) as bins,
  (select coalesce(sum(device),0)::int from bins) as device,(select coalesce(sum(ip),0)::int from bins) as ip
`

export const ORDER_MAP_SQL = `with zip as materialized (
  select * from jsonb_to_recordset(?::jsonb) as z(zip text,x int,y int)
), bins as (
  select z.x,z.y,count(*)::int as count,
    case when ?::text='revenue' then sum(round((s.totals->>'original_order_total')::numeric*100))/100 else count(*) end as value
  from generate_series(?::timestamptz,?::timestamptz-interval '1 microsecond',interval '7 days') window_start
  cross join lateral (
    select ord.id,ord.version,ord.shipping_address_id,ord.currency_code from "order" ord
    where ord.deleted_at is null and not ord.is_draft_order and ord.status<>'canceled'
      and ord.created_at>=window_start and ord.created_at<least(window_start+interval '7 days',?::timestamptz) offset 0
  ) o join order_address a on a.id=o.shipping_address_id and a.deleted_at is null
  join zip z on z.zip=left(trim(a.postal_code),5)
  left join order_summary s on s.order_id=o.id and s.version=o.version and s.deleted_at is null
  where lower(a.country_code)='us'
    and trim(a.postal_code) ~ '^[0-9]{5}(-[0-9]{4}){0,1}$'
    and (?::text='count' or (upper(o.currency_code)=? and s.totals->>'original_order_total' is not null))
  group by z.x,z.y having count(*)>=3
)
select coalesce(json_agg(json_build_object('x',x,'y',y,'count',count,'value',value) order by x,y),'[]') as bins from bins
`
