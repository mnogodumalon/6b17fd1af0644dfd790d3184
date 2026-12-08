import { useMemo, useState } from 'react';
import { addMinutes, format, isBefore, parseISO, startOfWeek, endOfWeek } from 'date-fns';
import { IconAlertTriangle, IconPlus, IconCalendarX, IconCheck, IconBan, IconCertificate } from '@tabler/icons-react';
import type { DashboardData } from '@/hooks/useDashboardData';
import { useEntityCrud } from '@/components/EntityCrud';
import type { ProbestundenBuchungen } from '@/types/app';
import { LivingAppsService } from '@/services/livingAppsService';
import { lookupKey } from '@/lib/formatters';
import { dateFnsLocale, tx } from '@/i18n';
import { countOf } from '@/config/plan';
import { gruss, namen, undoToast, useClock } from '@/lib/polish';
import { DashboardGrid } from '@/components/DashboardGrid';
import { HeroBanner } from '@/components/HeroBanner';
import { StatStrip, StatStripItem } from '@/components/StatCard';
import { WorkList } from '@/components/WorkList';
import { Button } from '@/components/ui/button';
import { CalendarWidget, useCalendar, type CalendarEvent, type CalendarTone } from '@/components/widgets/CalendarWidget';

// Analyse: Wochenplan je Lehrkraft = Zeitachse → CalendarWidget (Wochenansicht, Stundenraster);
// Hero = vergangene, nicht abgehakte Probestunden; Aside = Stattgefunden ohne Vertrag + Ablehnungen.
// Layout: split + StatStrip; mobil schaltet das Widget selbst auf 3-Tage-Fenster.

type Buchung = ProbestundenBuchungen;

const statusOf = (b: Buchung) => lookupKey(b.fields.status) ?? 'gebucht';

export default function DashboardOverview({ data }: { data: DashboardData }) {
  const { lehrkraefte, setProbestundenBuchungen, fetchAll } = data;
  const clock = useClock();
  const cal = useCalendar({ initialView: 'week' });
  const [lehrkraftFilter, setLehrkraftFilter] = useState<string | null>(null);

  // ONE write path for the two office marks (stattgefunden / Vertrag) — optimistic + Undo.
  const mark = (b: Buchung, patch: { stattgefunden?: boolean; vertrag_abgeschlossen?: boolean }, msg: string) => {
    const before = { stattgefunden: b.fields.stattgefunden, vertrag_abgeschlossen: b.fields.vertrag_abgeschlossen };
    const apply = (p: typeof patch) =>
      setProbestundenBuchungen(prev => prev.map(x => x.record_id === b.record_id ? { ...x, fields: { ...x.fields, ...p } } : x));
    apply(patch);
    LivingAppsService.updateProbestundenBuchungenEntry(b.record_id, patch).catch(() => { void fetchAll(); });
    undoToast(msg, () => {
      apply(before);
      LivingAppsService.updateProbestundenBuchungenEntry(b.record_id, {
        stattgefunden: before.stattgefunden ?? false,
        vertrag_abgeschlossen: before.vertrag_abgeschlossen ?? false,
      }).catch(() => { void fetchAll(); });
    });
  };

  const isPast = (b: Buchung) => !!b.fields.termin && isBefore(parseISO(b.fields.termin), clock);
  const nextStep = (b: Buchung) => {
    if (statusOf(b) !== 'gebucht') return undefined;
    if (!b.fields.stattgefunden) {
      return isPast(b)
        ? { label: tx('Hat stattgefunden'), onClick: () => mark(b, { stattgefunden: true }, tx('Als stattgefunden markiert')) }
        : undefined;
    }
    if (!b.fields.vertrag_abgeschlossen) {
      return { label: tx('Vertrag abgeschlossen'), onClick: () => mark(b, { vertrag_abgeschlossen: true }, tx('Vertrag vermerkt')) };
    }
    return undefined;
  };

  const crud = useEntityCrud(data, {
    footer: top => (top.type === 'probestundenBuchungen' ? nextStep(top.record) : undefined),
  });
  const buchungen = crud.enriched.probestundenBuchungen;

  const nameOf = (b: Buchung) =>
    [b.fields.schueler_vorname, b.fields.schueler_nachname].filter(Boolean).join(' ') || '—';
  const lehrerOf = (b: { lehrkraftName?: string }) => b.lehrkraftName || tx('Ohne Lehrkraft');

  const active = useMemo(() => buchungen.filter(b => statusOf(b) === 'gebucht'), [buchungen]);
  const overdue = useMemo(
    () => active.filter(b => !b.fields.stattgefunden && isPast(b))
      .sort((a, b) => (a.fields.termin ?? '').localeCompare(b.fields.termin ?? '')),
    [active, clock],
  );
  const noContract = useMemo(
    () => active.filter(b => b.fields.stattgefunden && !b.fields.vertrag_abgeschlossen)
      .sort((a, b) => (b.fields.termin ?? '').localeCompare(a.fields.termin ?? '')),
    [active],
  );
  const rejected = useMemo(() => buchungen.filter(b => statusOf(b) === 'abgelehnt'), [buchungen]);

  const weekStart = startOfWeek(clock, { weekStartsOn: 1 });
  const weekEnd = endOfWeek(clock, { weekStartsOn: 1 });
  const thisWeek = active.filter(b => {
    if (!b.fields.termin) return false;
    const d = parseISO(b.fields.termin);
    return d >= weekStart && d <= weekEnd;
  });
  const held = active.filter(b => b.fields.stattgefunden);
  const contracts = held.filter(b => b.fields.vertrag_abgeschlossen);

  const lehrerOptions = useMemo(
    () => lehrkraefte.filter(l => l.fields.aktiv !== false)
      .map(l => ({ id: l.record_id, name: [l.fields.vorname, l.fields.nachname].filter(Boolean).join(' ') })),
    [lehrkraefte],
  );

  const events = useMemo<CalendarEvent[]>(
    () => active
      .filter(b => b.fields.termin)
      .filter(b => !lehrkraftFilter || (b.fields.lehrkraft ?? '').endsWith(`/${lehrkraftFilter}`))
      .map(b => {
        const start = b.fields.termin!.slice(0, 16);
        const tone: CalendarTone = b.fields.vertrag_abgeschlossen ? 'success'
          : b.fields.stattgefunden ? 'default'
          : isPast(b) ? 'warning' : 'primary';
        return {
          id: `buchung:${b.record_id}`,
          start,
          end: format(addMinutes(parseISO(start), 30), "yyyy-MM-dd'T'HH:mm"),
          title: `${nameOf(b)}`,
          subtitle: `${lehrerOf(b)}${b.fields.instrument ? ' · ' + b.fields.instrument.label : ''}`,
          tone,
        };
      }),
    [active, lehrkraftFilter, clock],
  );

  const openById = (id: string) => {
    const r = buchungen.find(b => b.record_id === id);
    if (r) crud.probestundenBuchungen.openDetail(r);
  };

  const nextUp = active
    .filter(b => b.fields.termin && !isPast(b))
    .sort((a, b) => (a.fields.termin ?? '').localeCompare(b.fields.termin ?? ''))[0];

  const context = overdue.length === 0 && nextUp
    ? tx`Als Nächstes kommt ${nameOf(nextUp)} zu ${lehrerOf(nextUp)} (${format(parseISO(nextUp.fields.termin!), 'EEE HH:mm', { locale: dateFnsLocale() })}).`
    : noContract.length > 0
      ? tx`${namen(noContract.map(nameOf))} hatten eine Probestunde — noch ohne Vertrag.`
      : tx`Keine offenen Probestunden — alles erledigt.`;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{gruss(clock)}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{context}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <a href="#/intents/probestunde-nachtragen"><IconPlus size={16} className="shrink-0" />{tx('Probestunde nachtragen')}</a>
          </Button>
          <Button asChild variant="outline">
            <a href="#/intents/probestunde-absagen"><IconCalendarX size={16} className="shrink-0" />{tx('Probestunde absagen')}</a>
          </Button>
        </div>
      </header>

      <DashboardGrid
        variant="split"
        hero={overdue.length > 0 ? (
          <HeroBanner
            icon={<IconAlertTriangle size={18} />}
            action={{ label: tx('Hat stattgefunden'), onClick: () => mark(overdue[0], { stattgefunden: true }, tx('Als stattgefunden markiert')) }}
          >
            <b>{namen(overdue.map(nameOf))}</b>{' '}
            {tx`— Probestunde ist vorbei, aber noch nicht als stattgefunden markiert (zuerst: ${lehrerOf(overdue[0])}, ${format(parseISO(overdue[0].fields.termin!), 'dd.MM. HH:mm')}).`}
          </HeroBanner>
        ) : undefined}
        kpis={
          <StatStrip>
            <StatStripItem
              title={tx('Diese Woche')}
              value={thisWeek.length}
              onClick={() => { cal.setView('week'); cal.setCursor(clock); }}
              active={false}
            />
            <StatStripItem
              title={tx('Ohne Vertrag')}
              value={noContract.length}
              tone={noContract.length > 0 ? 'warning' : 'default'}
            />
            <StatStripItem
              title={tx('Vertragsquote')}
              value={held.length > 0 ? `${Math.round((contracts.length / held.length) * 100)} %` : '—'}
              tone={contracts.length > 0 ? 'success' : 'default'}
            />
          </StatStrip>
        }
        aside={
          <>
            <WorkList
              title={tx('Stattgefunden, kein Vertrag')}
              icon={<IconCertificate size={14} />}
              items={noContract.map(b => ({
                id: b.record_id,
                title: nameOf(b),
                secondLine: <span className="text-muted-foreground">{lehrerOf(b)} · {format(parseISO(b.fields.termin!), 'dd.MM.')}</span>,
                action: nextStep(b),
              }))}
              onItemClick={openById}
              empty={{ text: tx('Alle Probestunden mit Vertrag oder noch offen.') }}
            />
            <WorkList
              title={tx('Abgelehnte Buchungen')}
              icon={<IconBan size={14} />}
              items={rejected.map(b => ({
                id: b.record_id,
                title: nameOf(b),
                secondLine: <span className="text-muted-foreground">{b.fields.notiz || tx('Kein Grund angegeben')}</span>,
              }))}
              onItemClick={openById}
              empty={{ text: tx('Bisher wurde keine Buchung abgelehnt.') }}
            />
          </>
        }
        primary={
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={lehrkraftFilter === null ? 'default' : 'outline'} onClick={() => setLehrkraftFilter(null)}>
                {tx('Alle Lehrkräfte')}
              </Button>
              {lehrerOptions.map(l => (
                <Button
                  key={l.id}
                  size="sm"
                  variant={lehrkraftFilter === l.id ? 'default' : 'outline'}
                  onClick={() => setLehrkraftFilter(f => (f === l.id ? null : l.id))}
                >
                  {l.name}
                </Button>
              ))}
            </div>
            <CalendarWidget
              events={events}
              view={cal.view}
              referenceDate={cal.cursor}
              locale={dateFnsLocale()}
              onViewChange={cal.setView}
              onCursorChange={cal.setCursor}
              onEventClick={ev => openById(ev.id.split(':')[1] ?? '')}
              onEmptyClick={date => {
                if (!crud.probestundenBuchungen.canWrite) return;
                crud.probestundenBuchungen.openCreate({
                  termin: format(date, "yyyy-MM-dd'T'HH:mm"),
                  ...(lehrkraftFilter ? { lehrkraft: lehrkraftFilter } : {}),
                });
              }}
            />
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <IconCheck size={14} className="shrink-0" />
              {tx`Abgesagte und abgelehnte Termine geben den Slot wieder frei — ${countOf('probestunden_buchungen', active.length, tx('Buchungen'))} aktiv.`}
            </p>
          </div>
        }
      />
      {crud.surfaces}
    </div>
  );
}
