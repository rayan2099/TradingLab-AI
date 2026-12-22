import 'server-only';
import type { Q } from './db';
import type { Space } from './http';

// Run inside asUser. Independent aggregations prevent a one-to-many join from multiplying P&L.
export async function agentReport(q: Q, space: Space) {
  const rows = await q(
    `select s.id, s.exchange_id market, e.currency, s.session_date as day, s.mode, s.status,
            a.agent_key as agent, a.display_name as name, a.version_key as version, a.cohort, a.starting_capital as capital,
            coalesce((
              select json_agg(json_build_object(
                'id',p.id,'strategy',p.strategy_version_id,'opened',p.opened_at,'closed',p.closed_at,
                'qty',p.qty,'entry',p.entry,'exit',p.exit,'fees',p.fees,'net',p.net,
                'symbol',i.symbol,'reason',p.exit_reason) order by p.opened_at desc,p.id)
              from opportunities o join positions p on p.opportunity_id=o.id join instruments i on i.id=p.instrument_id
              where o.run_id=s.id and o.owner_id=s.owner_id and o.space=s.space
            ),'[]'::json) as trades,
            coalesce((
              select json_agg(json_build_object(
                'id',b.id,'at',b.requested_at,'side',b.side,'status',b.status,'qty',b.qty,
                'price',b.price,'symbol',i.symbol,'reason',b.reason) order by b.requested_at desc,b.id)
              from opportunities o join orders b on b.opportunity_id=o.id join instruments i on i.id=b.instrument_id
              where o.run_id=s.id and o.owner_id=s.owner_id and o.space=s.space
            ),'[]'::json) as orders,
            coalesce((
              select json_agg(json_build_object(
                'id',d.id,'at',d.decided_at,'strategy',d.strategy_version_id,'symbol',i.symbol,
                'track',d.track,'verdict',d.verdict,'reason',d.reason) order by d.cutoff desc,d.id)
              from decisions d join instruments i on i.id=d.instrument_id
              where d.run_id=s.id and d.owner_id=s.owner_id and d.space=s.space
            ),'[]'::json) as decisions
     from session_runs s join exchanges e on e.id=s.exchange_id
     left join agent_run_attribution a on a.run_id=s.id and a.owner_id=s.owner_id and a.space=s.space
     where s.space=$1 order by s.session_date desc,s.created_at desc,s.id`,
    [space],
  );
  const checks = await q(
    `select distinct on (a.account_id,a.agent_key,a.version_key)
      a.id, a.display_name, a.version_key, a.passed, a.expires_at, w.exchange_id, w.name as account,
      p.id as permission_id, coalesce(p.approved,false) as approved,
      a.expires_at>clock_timestamp() and a.passed @> array['learn','observe','reason','discover','verify'] as eligible
     from agent_assessments a join accounts w on w.id=a.account_id and w.owner_id=a.owner_id and w.space=a.space
     left join lateral (select h.id,h.approved from agent_permissions h where h.assessment_id=a.id order by h.seq desc limit 1) p on true
     where a.space=$1 order by a.account_id,a.agent_key,a.version_key,a.created_at desc,a.id desc`,
    [space],
  );
  return { rows, checks };
}
