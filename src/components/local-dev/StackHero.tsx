import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { ExternalLink, FileText, Play, Plus, Power, RefreshCw, RotateCw, Square, Wrench } from "lucide-react";
import { Art, type ArtName } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { HeroCard } from "@/components/ui/page-header";
import { ProgressBar } from "@/components/ui/progress";
import { plainReason } from "@/lib/localDevUtils";
import { isStackBusy, repairFor, serviceName, servicePort, useLocalDevStore } from "@/stores/localDevStore";
import { serviceGroupOf, serviceStatusDetail, isServiceRunning } from "@/types/localDev";
import { useStackHealth } from "./serviceView";

interface Hero {
  art: ArtName;
  title: string;
  description: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}

const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
const services = (n: number) => `${n} service${n === 1 ? "" : "s"}`;
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** The whole situation in words, and what to do next. */
export function StackHero() {
  const hero = useHero();
  return (
    <HeroCard
      className="max-[820px]:gap-5 max-[820px]:px-5"
      art={
        <motion.div
          key={hero.art}
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={
            hero.art === "alldone"
              ? { type: "spring", stiffness: 480, damping: 18 }
              : { type: "spring", stiffness: 420, damping: 34 }
          }
        >
          <Art name={hero.art} className="max-[820px]:size-28" />
        </motion.div>
      }
      title={hero.title}
      description={hero.description}
      actions={hero.actions}
    >
      {hero.children}
    </HeroCard>
  );
}

function useHero(): Hero {
  const s = useLocalDevStore();
  const { health, off, running, alive, dns } = useStackHealth();
  const { run } = s;
  /** One action at a time: what would be refused can't be pressed */
  const busy = isStackBusy(s);
  const nameOf = (id: string) => {
    const service = s.services.find((x) => x.id === id);
    return service ? serviceName(service) : id;
  };

  const stopAll = (
    <Button variant="ghost" disabled={busy} onClick={() => void s.stopStack()}>
      <Power />
      Stop everything
    </Button>
  );

  // ── Something runs now ────────────────────────────────────────────
  if (run) {
    if (run.action === "stop") {
      return {
        art: "localdev",
        title: "Stopping",
        description: "Services close one by one. A database can take up to a minute.",
        children: <ProgressBar label="Stopping services" className="mt-2 max-w-[420px]" />,
      };
    }
    const upCount = run.settled.filter((id) =>
      s.services.some((x) => x.id === id && isServiceRunning(x.status)),
    ).length;
    const current = run.current && nameOf(run.current);
    const port = servicePort(s, "nginx");
    return {
      art: "localdev",
      title: run.action === "start" ? "Starting up" : "Restarting",
      description: !current ? (
        "Looking up your services."
      ) : (
        <>
          {upCount} of {services(run.ids.length)} {upCount === 1 ? "is" : "are"} running.{" "}
          {!run.slow
            ? `${current} is ${run.action === "start" ? "starting" : "restarting"}.`
            : run.current === "nginx" && port !== null && port < 1024
              ? "nginx takes longer than usual. macOS may be asking for your password."
              : `${current} takes longer than usual.`}
        </>
      ),
      children: (
        <ProgressBar
          label="Services started"
          value={current ? run.settled.length / run.ids.length : undefined}
          className="mt-2 max-w-[420px]"
        />
      ),
      actions: (
        <Button variant="outline" loading={run.cancelled} onClick={s.cancelRun}>
          <Square />
          {run.cancelled ? `Stopping after ${current ?? "this step"}` : "Stop"}
        </Button>
      ),
    };
  }
  const starting = Object.keys(s.serviceBusy).filter((id) => s.serviceBusy[id] === "start");
  if (starting.length > 0) {
    return {
      art: "localdev",
      title: `Starting ${list(starting.map(nameOf))}`,
      description:
        running > 0 ? `${services(running)} ${running === 1 ? "is" : "are"} running.` : "It takes a few seconds.",
      children: <ProgressBar label="Starting" className="mt-2 max-w-[420px]" />,
    };
  }

  // ── Something is broken ───────────────────────────────────────────
  const dnsOk = dns.kind === "healthy" || dns.kind === "adopted";
  const broken = s.services
    .flatMap((service) => {
      const { status } = service;
      if (isServiceRunning(status)) return [];
      const startError = s.startErrors[service.id];
      if (startError) return service.id === "dnsmasq" && dnsOk ? [] : [{ service, reason: startError }];
      // Another copy on the port of a service nobody started is not a failure.
      const failed =
        health.requiredIds.has(service.id) &&
        service.id !== "dnsmasq" &&
        (status.status === "error" ||
          (status.status === "unhealthy" && (!!status.pid || serviceGroupOf(service) === "web")));
      return failed ? [{ service, reason: serviceStatusDetail(status) ?? "" }] : [];
    })
    .sort((a, b) => Number(a.service.id === "dnsmasq") - Number(b.service.id === "dnsmasq"));
  if (broken.length > 0) {
    const [{ service, reason }] = broken;
    const { id, status } = service;
    const hangs = status.status === "unhealthy" && !!status.pid;
    const repair = repairFor(id, reason);
    const others = broken.slice(1).map((b) => serviceName(b.service));
    const retry = (
      <Button
        variant={repair ? "outline" : "default"}
        disabled={busy}
        onClick={() => void (hangs ? s.restartService(id) : s.startService(id))}
      >
        <RotateCw />
        {hangs ? "Restart it" : "Try again"}
      </Button>
    );
    return {
      art: "repair",
      title: `${serviceName(service)} ${hangs ? "has a problem" : "couldn't start"}`,
      description: (
        <span className="line-clamp-3 break-words" title={reason}>
          {sentence(plainReason(reason, servicePort(s, id)))}
          {others.length > 0 && ` ${list(others)} also ${others.length === 1 ? "has" : "have"} a problem.`}
          {running > 0 &&
            ` The other ${running === 1 ? "service is" : `${running} services are`} running.`}
        </span>
      ),
      actions: (
        <>
          {repair && (
            <Button onClick={repair.run}>
              <Wrench />
              {repair.label}
            </Button>
          )}
          {retry}
          <Button variant="ghost" onClick={() => s.revealServiceLog(id)}>
            <FileText />
            Show log
          </Button>
          {alive && stopAll}
          {s.startErrors[id] && (
            <Button variant="ghost" onClick={() => s.dismissStartError(id)}>
              Dismiss
            </Button>
          )}
        </>
      ),
    };
  }

  // ── Not installed ─────────────────────────────────────────────────
  if (health.web.requiredTotal === 0) {
    return {
      art: "repair",
      title: "Local Dev isn't set up yet",
      description: "nginx and PHP aren't installed. Add a version of each to run your sites.",
      actions: (
        <>
          <Button onClick={() => s.setTab("settings")}>
            <Plus />
            Add versions
          </Button>
          <Button variant="outline" onClick={() => s.setTab("doctor")}>
            Open Doctor
          </Button>
          {alive && stopAll}
        </>
      ),
    };
  }

  const sites = s.sitesResult?.sites ?? [];
  const siteCount = `${sites.length} site${sites.length === 1 ? " is" : "s are"}`;

  if (health.web.healthy) {
    const first = sites.find((site) => site.path !== "");
    return {
      art: "alldone",
      title: "Local Dev is running",
      description: [
        s.startedIn !== null && off.length === 0
          ? `Everything started in ${s.startedIn} seconds.`
          : `${services(running)} ${running === 1 ? "is" : "are"} running.`,
        off.length > 0 ? `${list(off)} ${off.length === 1 ? "is" : "are"} off.` : "",
        health.dnsDegraded
          ? "Site addresses don't resolve yet, see DNS below."
          : first
            ? "Your sites are open for work."
            : "Add a site to open it here.",
      ]
        .filter(Boolean)
        .join(" "),
      actions: (
        <>
          {first ? (
            <Button onClick={() => void s.openSiteUrl(first.name)}>
              <ExternalLink />
              Open {first.name}.{first.tld}
            </Button>
          ) : (
            <Button onClick={() => s.setTab("sites")}>
              <Plus />
              Add a site
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={() => void s.restartStack()}>
            <RefreshCw />
            Restart
          </Button>
          {off.length > 0 && (
            <Button variant="outline" disabled={busy} onClick={() => void s.startStack()}>
              <Play />
              Start the rest
            </Button>
          )}
          {stopAll}
        </>
      ),
    };
  }

  if (alive) {
    return {
      art: "localdev",
      title: "Local Dev is partly running",
      description: `${services(running)} ${running === 1 ? "is" : "are"} running. ${list(off)} ${
        off.length === 1 ? "is" : "are"
      } off, so sites may not open.`,
      actions: (
        <>
          <Button disabled={busy} onClick={() => void s.startStack()}>
            <Play />
            Start the rest
          </Button>
          {stopAll}
        </>
      ),
    };
  }

  return {
    art: "localdev",
    title: "Local Dev is off",
    description:
      sites.length > 0 ? `${siteCount} ready to run.` : "Start the services, then add a site to open it.",
    actions: (
      <Button disabled={busy} onClick={() => void s.startStack()}>
        <Power />
        Start everything
      </Button>
    ),
  };
}
