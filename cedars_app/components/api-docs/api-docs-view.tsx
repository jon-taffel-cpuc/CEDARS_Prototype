'use client';

/**
 * API page (/developers): documentation for the proposed CEDARS developer API.
 * The CEDARS_API schema it describes is a design, not built yet; the banner
 * and badges say so. Content comes from lib/api-docs.ts.
 */

import { CodeBlock, CodeTabs } from '@/components/api-docs/code';
import { DataModel } from '@/components/api-docs/model';
import { Badge } from '@/components/ui/badge';
import {
  ACCOUNT,
  API_PURPOSE,
  API_SCHEMA,
  API_WH,
  BUILD,
  CET_REQUEST,
  CET_RULES,
  CET_TODAY,
  CONVENTIONS,
  CURRENT_ROLES,
  EXAMPLES,
  HOST,
  ONBOARDING,
  ROLES,
  ROUTINES,
  SOURCE_SCHEMA,
  TOC,
  VIEWS,
} from '@/lib/api-docs';
import { useEffect, useState } from 'react';

function Mono({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-zone px-1.5 py-0.5 font-mono text-[0.86em]">{children}</code>;
}

function Section({ id, title, lead, children }: { id: string; title: string; lead?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-6 border-t pt-8 first:border-t-0 first:pt-0">
      <h2 id={`${id}-h`} className="text-[26px] font-bold text-heading">
        {title}
      </h2>
      {lead && <p className="mt-1.5 max-w-[78ch] text-[16px] text-muted-foreground">{lead}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

function Toc() {
  const [active, setActive] = useState<string>(TOC[0].id);
  useEffect(() => {
    // The current section is the last one whose heading has scrolled past the top third of the window.
    const onScroll = () => {
      const line = window.innerHeight / 3;
      let id: string = TOC[0].id;
      for (const t of TOC) {
        const el = document.getElementById(t.id);
        if (el && el.getBoundingClientRect().top <= line) id = t.id;
      }
      setActive(id);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return (
    <nav aria-label="On this page" className="lg:sticky lg:top-6">
      <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">On this page</p>
      <ol className="flex flex-wrap gap-x-4 gap-y-1 lg:flex-col lg:gap-0.5">
        {TOC.map((t) => (
          <li key={t.id}>
            <a
              href={`#${t.id}`}
              aria-current={active === t.id ? 'location' : undefined}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(t.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                setActive(t.id);
              }}
              className={`block border-l-[3px] py-1 pl-3 text-[14.5px] font-semibold no-underline ${
                active === t.id ? 'border-gold text-heading' : 'border-transparent text-muted-foreground hover:text-heading'
              }`}
            >
              {t.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Overview() {
  const ways = [
    { t: 'SQL', d: 'Query the _V1 views from Snowsight, notebooks, Python, R, Excel, Power BI or Tableau, with any Snowflake driver.' },
    { t: 'Procedures', d: 'Run the CET, look up zTRM values and submit claims or evaluation results with CALL, so every tool follows the same rules.' },
    { t: 'REST', d: 'Send the same SQL over HTTPS with the Snowflake SQL API, for web apps and languages without a driver.' },
  ];
  const tier = 'rounded-xl border bg-card p-3.5';
  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-3">
        {ways.map((w) => (
          <div key={w.t} className="cet-card">
            <h3 className="text-lg font-bold text-heading">{w.t}</h3>
            <p className="mt-1 text-[14.5px]">{w.d}</p>
          </div>
        ))}
      </div>
      <figure className="cet-zone">
        <figcaption className="mb-3 text-sm font-semibold">Where the API sits</figcaption>
        <div className="grid items-stretch gap-2 md:grid-cols-[1fr_auto_1.3fr_auto_1.3fr]">
          <div className={tier}>
            <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Your tools</p>
            <p className="mt-1 text-[14px]">Scripts, notebooks, dashboards, PA filing systems, evaluator models</p>
          </div>
          <span aria-hidden="true" className="self-center text-center text-xl text-muted-foreground max-md:rotate-90">→</span>
          <div className={`${tier} border-2 border-gold`}>
            <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Proposed · <span className="font-mono normal-case">{API_SCHEMA}</span>
            </p>
            <p className="mt-1 text-[14px]">
              {VIEWS.length} versioned views, {ROUTINES.length} routines, {ROLES.length} roles, a row access policy and the{' '}
              <Mono>{API_WH}</Mono> warehouse
            </p>
          </div>
          <span aria-hidden="true" className="self-center text-center text-xl text-muted-foreground max-md:rotate-90">→</span>
          <div className={tier}>
            <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Today · <span className="font-mono normal-case">{SOURCE_SCHEMA}</span>
            </p>
            <p className="mt-1 text-[14px]">
              <Mono>CEDARS_PROTO_*</Mono> claims, programs and evaluation, and the ReCET engine (<Mono>EEOPS_BCA_*</Mono>)
            </p>
          </div>
        </div>
      </figure>
      <p className="max-w-[78ch] text-[15px]">
        Callers only see the API schema. The tables underneath can change (a rebuild, a new loader, eTRM in place of zTRM) without breaking
        anyone, because the views keep their columns. This app would move onto the same views, so the app and outside tools show the same
        numbers.
      </p>
    </div>
  );
}

function Access() {
  return (
    <div className="space-y-6">
      <div className="grid gap-3 lg:grid-cols-3">
        {ONBOARDING.map((o) => (
          <div key={o.who} className="cet-card">
            <h3 className="text-lg font-bold text-heading">{o.who}</h3>
            <dl className="mt-2 space-y-1.5 text-[14px]">
              <div>
                <dt className="inline font-semibold">User: </dt>
                <dd className="inline">{o.user}</dd>
              </div>
              <div>
                <dt className="inline font-semibold">Sign-in: </dt>
                <dd className="inline">{o.auth}</dd>
              </div>
            </dl>
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-[14px]">
              {o.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
        ))}
      </div>

      <div className="cet-card overflow-x-auto">
        <h3 className="mb-2 text-lg font-bold text-heading">API roles</h3>
        <table className="bptbl min-w-[720px]">
          <thead>
            <tr>
              <th>Role</th>
              <th>For</th>
              <th>Can</th>
              <th>Cannot</th>
            </tr>
          </thead>
          <tbody>
            {ROLES.map((r) => (
              <tr key={r.name}>
                <td className="font-mono text-[12.5px] font-semibold">{r.name}</td>
                <td>{r.who}</td>
                <td>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {r.can.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </td>
                <td>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {r.cannot.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="cet-zone text-[14.5px]">
          <h3 className="font-bold text-heading">Who sees which rows</h3>
          <p className="mt-1">
            Filed CEDARS claims, budgets and published evaluation results are public, so every API role reads all of them. A row access policy,{' '}
            <Mono>PA_SCOPE</Mono>, limits three things: held claim batches (the submitting PA and CPUC staff), CET jobs (the person who ran them,
            plus published examples) and candidate evaluation result sets (the evaluator and CPUC staff). A <Mono>PA_ACCESS</Mono> table maps each
            user to their PA.
          </p>
        </div>
        <div className="cet-zone text-[14.5px]">
          <h3 className="font-bold text-heading">Roles on the schema today</h3>
          <ul className="mt-1 space-y-1">
            {CURRENT_ROLES.map((r) => (
              <li key={r.name}>
                <Mono>{r.name}</Mono> {r.note}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted-foreground">
            Neither is meant for outside parties. The API roles would be granted up to <Mono>CPUC_ED_TITLE20_RL</Mono> so the owners keep full
            control.
          </p>
        </div>
      </div>

      <div className="cet-zone text-[14.5px]">
        <h3 className="font-bold text-heading">Connection details</h3>
        <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[150px_1fr]">
          <dt className="font-semibold">Account identifier</dt>
          <dd className="font-mono text-[12px] [overflow-wrap:anywhere]">{ACCOUNT}</dd>
          <dt className="font-semibold">Host</dt>
          <dd className="font-mono text-[12px] [overflow-wrap:anywhere]">{HOST}</dd>
          <dt className="font-semibold">Database · schema</dt>
          <dd className="font-mono text-[13px]">{API_SCHEMA}</dd>
          <dt className="font-semibold">Warehouse</dt>
          <dd className="font-mono text-[13px]">{API_WH}</dd>
        </dl>
        <p className="mt-2 text-muted-foreground">
          A programmatic access token (PAT) replaces the password in drivers, Power BI and Excel, and goes in the Authorization header for the
          SQL API. Snowflake requires a network policy on the user to authenticate with a PAT. Issue PATs with a <Mono>ROLE_RESTRICTION</Mono>{' '}
          and an expiry.
        </p>
      </div>
    </div>
  );
}

function Cet() {
  const run = ROUTINES.find((r) => r.name === 'RUN_CET');
  const steps = [
    ['CALL RUN_CET(request)', 'Checks the request, fills each claim from zTRM, freezes the inputs and returns a job_id.'],
    ['QUEUED', `The job waits in CET_JOBS_V1. The CET_WORKER task picks it up and calls EEOPS_BCA_RUN_JOB.`],
    ['RUNNING → SUCCEEDED', 'ReCET prices every claim against the chosen ACC. A failure sets FAILED with the error.'],
    ['Read results', 'CET_RESULTS_PROGRAM_V1, CET_RESULTS_CLAIM_V1 and CET_HOURLY_V1, by job_id.'],
  ];
  return (
    <div className="space-y-5">
      <ol className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
        {steps.map(([t, d], i) => (
          <li key={t} className="cet-card [overflow-wrap:anywhere]">
            <span className="text-sm font-bold tabular-nums text-teal dark:text-link">{String(i + 1).padStart(2, '0')}</span>
            <h3 className="mt-0.5 font-mono text-[14px] font-bold text-heading">{t}</h3>
            <p className="mt-1 text-[14px]">{d}</p>
          </li>
        ))}
      </ol>

      <div className="cet-card overflow-x-auto">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-lg font-bold text-heading">
            Request: <span className="font-mono text-[15px]">{run?.signature}</span>
          </h3>
          <span className="font-mono text-[12.5px] text-muted-foreground">returns {run?.returns}</span>
        </div>
        <table className="bptbl min-w-[640px]">
          <thead>
            <tr>
              <th>Field</th>
              <th>Type</th>
              <th>Required</th>
              <th>Rule</th>
            </tr>
          </thead>
          <tbody>
            {CET_REQUEST.map((f) => (
              <tr key={f.field}>
                <td className="font-mono text-[12.5px] font-semibold">{f.field}</td>
                <td className="font-mono text-[12.5px]">{f.type}</td>
                <td>{f.req ? 'Yes' : 'No'}</td>
                <td>{f.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="cet-zone text-[14.5px]">
          <h3 className="font-bold text-heading">Rules RUN_CET applies for you</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {CET_RULES.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
        <div className="cet-zone text-[14.5px]">
          <h3 className="font-bold text-heading">zTRM is a placeholder</h3>
          <p className="mt-1">
            RUN_CET fills measure values from zTRM: medians of the 2024–2026 filed claims by measure and climate zone. zTRM is a placeholder,
            an example of what the real eTRM lookup would provide. When eTRM is available it replaces zTRM under <Mono>ZTRM_LOOKUP</Mono> and{' '}
            <Mono>ZTRM_MEASURES_V1</Mono>, and the request format stays the same.
          </p>
          <p className="mt-2">
            API runs are ReCET jobs with <Mono>PURPOSE = &apos;{API_PURPOSE}&apos;</Mono>, named <Mono>CEDARS API: …</Mono>, so they stay
            separate from CET sandbox runs in the app.
          </p>
        </div>
      </div>

      <details className="cet-card">
        <summary className="cursor-pointer text-[15.5px] font-bold text-heading">How a CET run starts today, without the API</summary>
        <p className="mt-2 max-w-[78ch] text-[14.5px]">
          The CET sandbox does these four steps itself (<Mono>lib/cet-server.ts</Mono>). A caller would have to build the ReCET Measure rows,
          apply the CEDARS→CET rules and run a long CALL on their own. RUN_CET hides all of that behind one checked request.
        </p>
        <div className="mt-3">
          <CodeBlock code={CET_TODAY} lang="sql" label="Today · ReCET job tables" />
        </div>
      </details>
    </div>
  );
}

function Submit() {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="cet-card text-[14.5px]">
          <h3 className="text-lg font-bold text-heading">Claims, from program administrators</h3>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>
              PUT the quarterly claims CSV to <Mono>@CEDARS_API.INBOX/&lt;PA&gt;/</Mono>.
            </li>
            <li>
              <Mono>SUBMIT_CLAIMS(file, year, &apos;preview&apos;)</Mono> runs the same checks as the upload in Programs and Claims and returns
              errors, warnings, rows and TSB.
            </li>
            <li>
              <Mono>&apos;save&apos;</Mono> stores it as a held batch. Only the PA and CPUC staff see it.
            </li>
            <li>
              CPUC staff review it and load it (<Mono>CEDARS_PROTO_LOAD_BATCH</Mono>). It then shows up in <Mono>CLAIMS_V1</Mono> for everyone.
            </li>
          </ol>
        </div>
        <div className="cet-card text-[14.5px]">
          <h3 className="text-lg font-bold text-heading">Ex post results, from evaluators</h3>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>
              PUT the results CSV (GRR and NTG by year, PA, sector and measure) to <Mono>@CEDARS_API.INBOX/eval/</Mono>.
            </li>
            <li>
              <Mono>SUBMIT_EVAL_RESULTS(file, note, &apos;preview&apos;)</Mono> runs the checks from the Evaluation page.
            </li>
            <li>
              <Mono>&apos;save&apos;</Mono> stores a candidate result set.
            </li>
            <li>
              CPUC staff publish it on the Evaluation page. It becomes a new version in <Mono>EVAL_RESULTS_V1</Mono>, and{' '}
              <Mono>EVAL_CLAIMS_V1</Mono> applies it.
            </li>
          </ol>
          <p className="mt-2 text-muted-foreground">Today the Evaluation page publishes on save. Through the API, CPUC staff would publish.</p>
        </div>
      </div>

      <div className="cet-card overflow-x-auto">
        <h3 className="mb-2 text-lg font-bold text-heading">All routines</h3>
        <table className="bptbl min-w-[760px]">
          <thead>
            <tr>
              <th>Routine</th>
              <th>What it does</th>
              <th>Returns</th>
              <th>Role</th>
              <th>Wraps today</th>
            </tr>
          </thead>
          <tbody>
            {ROUTINES.map((r) => (
              <tr key={r.name}>
                <td>
                  <span className="font-mono text-[12.5px] font-semibold">{r.signature}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{r.kind}</span>
                </td>
                <td>{r.desc}</td>
                <td className="font-mono text-[12px]">{r.returns}</td>
                <td className="font-mono text-[12px]">{r.role}</td>
                <td className="font-mono text-[12px]">
                  {r.wraps.map((w) => (
                    <span key={w} className="block">
                      {w}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Examples() {
  return (
    <div className="space-y-8">
      {EXAMPLES.map((e) => (
        <div key={e.id}>
          <h3 className="text-xl font-bold text-heading">{e.title}</h3>
          <p className="mb-3 mt-1 max-w-[78ch] text-[15px] text-muted-foreground">{e.intro}</p>
          <CodeTabs snippets={e.snippets} />
        </div>
      ))}
    </div>
  );
}

function Conventions() {
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {CONVENTIONS.map((c) => (
        <li key={c.title} className="cet-card">
          <h3 className="font-bold text-heading">{c.title}</h3>
          <p className="mt-1 text-[14.5px]">{c.body}</p>
        </li>
      ))}
    </ul>
  );
}

function Build() {
  return (
    <ol className="space-y-3">
      {BUILD.map((b, i) => (
        <li key={b.area} className="cet-card grid gap-2 md:grid-cols-[200px_1fr_260px]">
          <div className="flex items-baseline gap-3">
            <span className="text-sm font-bold tabular-nums text-teal dark:text-link">{String(i + 1).padStart(2, '0')}</span>
            <h3 className="font-bold text-heading">{b.area}</h3>
          </div>
          <ul className="list-disc space-y-0.5 pl-5 text-[14.5px]">
            {b.items.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <p className="text-[13px] text-muted-foreground">
            <span className="font-semibold">Start from: </span>
            <span className="font-mono text-[12px]">{b.from}</span>
          </p>
        </li>
      ))}
    </ol>
  );
}

export function ApiDocsView() {
  return (
    <div className="animate-rise">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">API</h1>
        <Badge variant="warning" className="text-[13px]">
          Proposed design
        </Badge>
      </div>
      <p className="mt-2 max-w-[78ch] text-[16px] text-muted-foreground">
        How CPUC staff, program administrators and contractors would connect their own tools to the CEDARS data model and the CET: what to
        connect to, what each view holds, how to run the CET and submit data, and code to start from.
      </p>
      <div role="note" className="mt-4 max-w-[90ch] rounded-xl border-2 border-gold bg-gold/10 px-4 py-3 text-[14.5px]">
        <strong>Not built yet.</strong> This page is the design for a developer to build. The <Mono>CEDARS_API</Mono> schema, its views,
        routines, roles and warehouse don&apos;t exist yet, so the examples won&apos;t run today. Each view lists the real objects it would read,
        and <em>Show columns</em> lists their live columns.
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-[190px_minmax(0,1fr)]">
        <aside>
          <Toc />
        </aside>
        <div className="min-w-0 space-y-12">
          <Section id="overview" title="Overview" lead="Three ways in, all through one stable schema.">
            <Overview />
          </Section>
          <Section
            id="access"
            title="Access and roles"
            lead="Everyone gets a named Snowflake user and one or more API roles. Outside parties come in through a network policy and sign in with MFA, a key pair or a token."
          >
            <Access />
          </Section>
          <Section
            id="model"
            title="Data model"
            lead={`${VIEWS.length} views in four groups. Each has a fixed grain and key, says what it is built on today, and lists its live columns.`}
          >
            <DataModel />
          </Section>
          <Section id="cet" title="Running the CET" lead="One procedure call queues a ReCET run; you poll its status and read the results from views.">
            <Cet />
          </Section>
          <Section
            id="submit"
            title="Submitting data"
            lead="PAs submit claims and evaluators submit ex post results through checked procedures. CPUC staff still decide what is loaded or published."
          >
            <Submit />
          </Section>
          <Section id="examples" title="Code examples" lead="Copy, set your user and token, and run. Each example is in SQL and Python, plus REST or Power BI where they fit.">
            <Examples />
          </Section>
          <Section id="conventions" title="Conventions" lead="What stays stable, what the numbers mean, and the limits.">
            <Conventions />
          </Section>
          <Section
            id="build"
            title="Build checklist"
            lead="For the developer: what to create to make this page true, and where the logic lives in this app today."
          >
            <Build />
          </Section>
        </div>
      </div>
    </div>
  );
}
