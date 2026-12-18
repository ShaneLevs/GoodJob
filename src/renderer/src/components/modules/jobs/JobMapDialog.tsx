import { useEffect, useMemo, useRef, useState } from "react";

import L from "leaflet";
import "leaflet/dist/leaflet.css";

import {
  CircleAlert,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  MapPin,
  Navigation,
  RefreshCw,
  Save,
  Trash2,
  TriangleAlert,
} from "lucide-react";

import type {
  CommuteMode,
  CommuteProfile,
  CommuteRoute,
  GeoPoint,
  Job,
  MapPlace,
  MapSettings,
  SavedHomeAddress,
  TransitLegMode,
} from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatJobLocation, jobAddressForMap, jobCityName, jobMapUrl } from "@/lib/job-location";
import {
  COMMUTE_MODES,
  citiesDiffer,
  commuteModeLabel,
  formatMapDistance,
  formatMapDuration,
} from "@/lib/map";
import { cn, ipcErrorMessage } from "@/lib/utils";

const HOME_COLOR = "#16a34a";
const WORK_COLOR = "#dc2626";
const ROUTE_COLOR = "#2563eb";

interface LegStyle {
  color: string;
  label: string;
  weight: number;
  dash?: string;
}

const LEG_STYLES: Record<TransitLegMode, LegStyle> = {
  walking: { color: "#64748b", label: "步行", weight: 4, dash: "2 8" },
  subway: { color: "#2563eb", label: "地铁", weight: 6 },
  bus: { color: "#ea580c", label: "公交", weight: 6 },
  railway: { color: "#7c3aed", label: "铁路", weight: 6 },
};

type BusyKind = "boot" | "home" | "route" | null;

/**
 * 岗位地图弹窗：
 * - 应用内用 Leaflet + 高德瓦片看公司位置（不再依赖系统浏览器跳转）；
 * - 居住地址支持保存多个历史记录：点输入框选，下拉里可删除；点「保存地址」才校验并保存；
 * - 居住地与工作地不在同一个城市时不计算通勤路线，提示可能需要在工作城市另行找房；
 * - 公共交通按步行 / 地铁 / 公交 / 铁路分色绘制，换乘点有标识，线路途经站点标出站名；
 * - 没有配置高德 Web 服务 Key 时给出配置入口，并保留外部地图打开兜底。
 */
export function JobMapDialog({
  job,
  companyName,
  open,
  onOpenSettings,
  onClose,
}: {
  job: Job;
  companyName: string;
  open: boolean;
  /** 跳到 设置 → 地图与通勤（调用方负责先关掉本弹窗）。 */
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const workAddress = useMemo(() => jobAddressForMap(job), [job]);
  const workCity = useMemo(() => jobCityName(job.baseLocation), [job]);
  const mapHref = useMemo(() => jobMapUrl(job), [job]);
  const locationLabel = useMemo(() => formatJobLocation(job), [job]);

  const [settings, setSettings] = useState<MapSettings | null>(null);
  const [profile, setProfile] = useState<CommuteProfile | null>(null);
  const [mode, setMode] = useState<CommuteMode>("transit");
  const [homeDraft, setHomeDraft] = useState("");
  const [workPlace, setWorkPlace] = useState<MapPlace | null>(null);
  const [homePlace, setHomePlace] = useState<MapPlace | null>(null);
  const [route, setRoute] = useState<CommuteRoute | null>(null);
  const [busy, setBusy] = useState<BusyKind>("boot");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const requestSeq = useRef(0);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const homeFieldRef = useRef<HTMLDivElement | null>(null);

  const mapReady = open && settings?.hasApiKey === true;
  const savedHomes = profile?.savedHomes ?? [];
  const busyCalculating = busy === "home" || busy === "route";
  const crossCity =
    homePlace !== null && workPlace !== null && citiesDiffer(homePlace.city, workPlace.city);
  const visibleRoute = crossCity ? null : route;

  // 打开弹窗时读取 Key 状态与当前空间通勤偏好；已保存居住地则自动算一次通勤路线。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const seq = ++requestSeq.current;
    setSettings(null);
    setProfile(null);
    setWorkPlace(null);
    setHomePlace(null);
    setRoute(null);
    setError(null);
    setNotice(null);
    setDropdownOpen(false);
    setBusy("boot");

    void (async () => {
      try {
        const [nextSettings, nextProfile] = await Promise.all([
          window.goodjob.map.getSettings(),
          window.goodjob.commute.get(),
        ]);
        if (!alive) return;
        setSettings(nextSettings);
        setProfile(nextProfile);
        setHomeDraft(nextProfile.homeAddress);
        setMode(nextProfile.mode);

        if (!nextSettings.hasApiKey) {
          setBusy(null);
          return;
        }

        let destination: MapPlace | null = null;
        if (workAddress !== "") {
          destination = await window.goodjob.map.locate(workAddress, workCity || undefined);
          if (!alive || seq !== requestSeq.current) return;
          setWorkPlace(destination);
        }

        if (nextProfile.homeAddress !== "") {
          let home = homeFromProfile(nextProfile);
          if (home === null) {
            const located = await window.goodjob.map.locate(
              nextProfile.homeAddress,
              nextProfile.homeCity || undefined,
            );
            if (!alive || seq !== requestSeq.current) return;
            const saved = await window.goodjob.commute.save({
              homeAddress: nextProfile.homeAddress,
              homeCity: located.city,
              homeLocation: located.location,
              savedHomes: upsertSavedHome(nextProfile.savedHomes, {
                address: nextProfile.homeAddress,
                city: located.city,
                location: located.location,
              }),
            });
            if (!alive || seq !== requestSeq.current) return;
            setProfile(saved);
            home = {
              address: saved.homeAddress,
              formattedAddress: located.formattedAddress,
              location: saved.homeLocation ?? located.location,
              city: saved.homeCity,
            };
          }
          if (!alive || seq !== requestSeq.current) return;
          setHomePlace(home);

          if (destination !== null && !citiesDiffer(home.city, destination.city)) {
            setBusy("route");
            const nextRoute = await window.goodjob.map.route({
              origin: home.location,
              destination: destination.location,
              originCity: home.city || undefined,
              destinationCity: destination.city || undefined,
              mode: nextProfile.mode,
            });
            if (!alive || seq !== requestSeq.current) return;
            setRoute(nextRoute);
          }
        }
      } catch (cause) {
        if (alive && seq === requestSeq.current) {
          setError(ipcErrorMessage(cause));
        }
      } finally {
        if (alive && seq === requestSeq.current) setBusy(null);
      }
    })();

    return () => {
      alive = false;
    };
  }, [open, workAddress, workCity]);

  // 下拉列表点外面关闭。
  useEffect(() => {
    if (!dropdownOpen) return;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (target instanceof Node && homeFieldRef.current?.contains(target) === true) return;
      setDropdownOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [dropdownOpen]);

  // Leaflet 底图只初始化一次（弹窗打开且已配置 Key 时）。
  useEffect(() => {
    if (!mapReady) return;
    const container = mapContainerRef.current;
    if (container === null) return;
    const map = L.map(container, {
      zoomControl: true,
      attributionControl: true,
      minZoom: 3,
      maxZoom: 18,
    });
    map.setView([34.5, 108.5], 4);
    L.tileLayer(
      "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
      {
        subdomains: "1234",
        maxZoom: 18,
        attribution: "© 高德地图",
      },
    ).addTo(map);
    const layers = L.layerGroup().addTo(map);
    mapRef.current = map;
    layersRef.current = layers;

    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 80);
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);

    return () => {
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, [mapReady]);

  // 标记与路线重绘：居住地、工作地点、路线任一变化后重新圈定视野。
  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!mapReady || map === null || layers === null) return;
    layers.clearLayers();
    const bounds: L.LatLngExpression[] = [];

    if (visibleRoute !== null) {
      if (visibleRoute.legs.length > 0) {
        drawTransitLegs(layers, visibleRoute, bounds);
      } else {
        for (const line of visibleRoute.polylines) {
          if (line.length < 2) continue;
          const latlngs = line.map((point) => [point.lat, point.lng] as L.LatLngTuple);
          layers.addLayer(
            L.polyline(latlngs, { color: ROUTE_COLOR, weight: 5, opacity: 0.85 }),
          );
          bounds.push(...latlngs);
        }
      }
    }
    if (workPlace !== null) {
      const point: L.LatLngTuple = [workPlace.location.lat, workPlace.location.lng];
      layers.addLayer(
        L.circleMarker(point, {
          radius: 8,
          color: "#ffffff",
          weight: 2,
          fillColor: WORK_COLOR,
          fillOpacity: 1,
        }).bindTooltip("工作地点", { direction: "top", offset: [0, -8] }),
      );
      bounds.push(point);
    }
    if (homePlace !== null) {
      const point: L.LatLngTuple = [homePlace.location.lat, homePlace.location.lng];
      layers.addLayer(
        L.circleMarker(point, {
          radius: 8,
          color: "#ffffff",
          weight: 2,
          fillColor: HOME_COLOR,
          fillOpacity: 1,
        }).bindTooltip("居住地", { direction: "top", offset: [0, -8] }),
      );
      bounds.push(point);
    }

    if (bounds.length === 1 && bounds[0] !== undefined) {
      map.setView(bounds[0], 15);
    } else if (bounds.length > 1) {
      map.fitBounds(L.latLngBounds(bounds), { padding: [36, 36], maxZoom: 16 });
    }
  }, [mapReady, workPlace, homePlace, visibleRoute]);

  const ensureWorkPlace = async (): Promise<MapPlace | null> => {
    if (workPlace !== null) return workPlace;
    if (workAddress === "") return null;
    const located = await window.goodjob.map.locate(workAddress, workCity || undefined);
    setWorkPlace(located);
    return located;
  };

  /** 保存当前输入的居住地址：先定位校验，成功才进入历史 / 设为当前。 */
  const saveHome = async (): Promise<void> => {
    const address = homeDraft.trim();
    if (address === "") {
      setError("请先填写居住地址。");
      return;
    }
    if (busy !== null) return;
    const seq = ++requestSeq.current;
    setBusy("home");
    setError(null);
    setNotice(null);
    setDropdownOpen(false);
    try {
      const existing = findSavedHome(profile?.savedHomes ?? [], address);
      let located: MapPlace;
      if (existing !== null) {
        located = {
          address: existing.address,
          formattedAddress: existing.address,
          location: existing.location,
          city: existing.city,
        };
      } else {
        located = await window.goodjob.map.locate(address);
        if (seq !== requestSeq.current) return;
      }

      const nextSaved = upsertSavedHome(profile?.savedHomes ?? [], {
        address: located.address,
        city: located.city,
        location: located.location,
      });
      const saved = await window.goodjob.commute.save({
        homeAddress: located.address,
        homeCity: located.city,
        homeLocation: located.location,
        savedHomes: nextSaved,
        mode,
      });
      if (seq !== requestSeq.current) return;
      setProfile(saved);
      setHomeDraft(saved.homeAddress);
      const activeHome: MapPlace = {
        address: saved.homeAddress,
        formattedAddress: located.formattedAddress,
        location: saved.homeLocation ?? located.location,
        city: saved.homeCity,
      };
      setHomePlace(activeHome);

      let destination: MapPlace | null = null;
      try {
        destination = await ensureWorkPlace();
      } catch (cause) {
        if (seq === requestSeq.current) setError(`已保存居住地址，但工作地点定位失败：${ipcErrorMessage(cause)}`);
        return;
      }
      if (seq !== requestSeq.current) return;
      if (destination === null) {
        setRoute(null);
        setNotice("已保存居住地址；这个岗位还没有可定位的工作地址。");
        return;
      }
      if (citiesDiffer(activeHome.city, destination.city)) {
        setRoute(null);
        setNotice("已保存居住地址；居住地与工作地点不在同一城市，不计算通勤路线。");
        return;
      }
      setBusy("route");
      const nextRoute = await window.goodjob.map.route({
        origin: activeHome.location,
        destination: destination.location,
        originCity: activeHome.city || undefined,
        destinationCity: destination.city || undefined,
        mode,
      });
      if (seq !== requestSeq.current) return;
      setRoute(nextRoute);
      setNotice("已保存居住地址，通勤路线按当前交通方式计算。");
    } catch (cause) {
      if (seq === requestSeq.current) {
        setError(ipcErrorMessage(cause));
      }
    } finally {
      if (seq === requestSeq.current) setBusy(null);
    }
  };

  /** 从下拉列表选一个以前保存的地址：设为当前居住地并按需重算路线。 */
  const selectSavedHome = async (home: SavedHomeAddress): Promise<void> => {
    setDropdownOpen(false);
    setHomeDraft(home.address);
    setError(null);
    setNotice(null);
    setRoute(null);
    const place: MapPlace = {
      address: home.address,
      formattedAddress: home.address,
      location: home.location,
      city: home.city,
    };
    setHomePlace(place);
    void window.goodjob.commute
      .save({ homeAddress: home.address, homeCity: home.city, homeLocation: home.location, mode })
      .then((saved) => {
        setProfile((prev) => (prev === null ? saved : { ...prev, ...saved }));
      })
      .catch(() => undefined);

    const seq = ++requestSeq.current;
    setBusy("route");
    try {
      const destination = await ensureWorkPlace();
      if (seq !== requestSeq.current) return;
      if (destination === null) {
        setNotice("已切换居住地址；这个岗位还没有可定位的工作地址。");
        return;
      }
      if (citiesDiffer(home.city, destination.city)) {
        setNotice("已切换居住地址；居住地与工作地点不在同一城市，不计算通勤路线。");
        return;
      }
      const nextRoute = await window.goodjob.map.route({
        origin: home.location,
        destination: destination.location,
        originCity: home.city || undefined,
        destinationCity: destination.city || undefined,
        mode,
      });
      if (seq !== requestSeq.current) return;
      setRoute(nextRoute);
    } catch (cause) {
      if (seq === requestSeq.current) setError(ipcErrorMessage(cause));
    } finally {
      if (seq === requestSeq.current) setBusy(null);
    }
  };

  /** 删除一个保存过的地址；如果删的是当前居住地，清空当前选择与路线。 */
  const removeSavedHome = async (address: string): Promise<void> => {
    const remaining = savedHomes.filter((home) => !sameAddress(home.address, address));
    const isActive = sameAddress(profile?.homeAddress ?? "", address);
    setError(null);
    try {
      const saved = isActive
        ? await window.goodjob.commute.save({
            savedHomes: remaining,
            homeAddress: "",
            homeCity: "",
            homeLocation: null,
          })
        : await window.goodjob.commute.save({ savedHomes: remaining });
      setProfile(saved);
      if (isActive) {
        requestSeq.current += 1;
        setBusy(null);
        setHomePlace(null);
        setRoute(null);
        if (sameAddress(homeDraft, address)) setHomeDraft("");
      }
      setNotice("已删除保存的地址；重新输入并点「保存地址」会再次加入。");
    } catch (cause) {
      setError(ipcErrorMessage(cause));
    }
  };

  const retryRoute = async (): Promise<void> => {
    if (homePlace === null || workPlace === null || busy !== null) return;
    if (citiesDiffer(homePlace.city, workPlace.city)) {
      setRoute(null);
      return;
    }
    const seq = ++requestSeq.current;
    setBusy("route");
    setError(null);
    setNotice(null);
    try {
      const nextRoute = await window.goodjob.map.route({
        origin: homePlace.location,
        destination: workPlace.location,
        originCity: homePlace.city || undefined,
        destinationCity: workPlace.city || undefined,
        mode,
      });
      if (seq !== requestSeq.current) return;
      setRoute(nextRoute);
    } catch (cause) {
      if (seq === requestSeq.current) {
        setRoute(null);
        setError(ipcErrorMessage(cause));
      }
    } finally {
      if (seq === requestSeq.current) setBusy(null);
    }
  };

  const changeMode = (next: CommuteMode): void => {
    if (next === mode || busyCalculating || busy === "boot") return;
    setMode(next);
    setNotice(null);
    setProfile((prev) => (prev === null ? prev : { ...prev, mode: next }));
    void window.goodjob.commute
      .save({ mode: next })
      .then((saved) => {
        if (saved.mode === next) {
          setProfile((prev) => (prev === null ? saved : { ...prev, ...saved }));
        }
      })
      .catch(() => undefined);
    if (homePlace === null || workPlace === null) {
      setRoute(null);
      return;
    }
    if (citiesDiffer(homePlace.city, workPlace.city)) {
      setRoute(null);
      return;
    }
    const seq = ++requestSeq.current;
    setBusy("route");
    setError(null);
    void window.goodjob.map
      .route({
        origin: homePlace.location,
        destination: workPlace.location,
        originCity: homePlace.city || undefined,
        destinationCity: workPlace.city || undefined,
        mode: next,
      })
      .then((nextRoute) => {
        if (seq !== requestSeq.current) return;
        setRoute(nextRoute);
      })
      .catch((cause: unknown) => {
        if (seq !== requestSeq.current) return;
        setRoute(null);
        setError(ipcErrorMessage(cause));
      })
      .finally(() => {
        if (seq === requestSeq.current) setBusy(null);
      });
  };

  const canSave = settings?.hasApiKey === true && homeDraft.trim() !== "" && busy === null;

  const workTitle = companyName.trim() !== "" ? `${companyName.trim()} · ${job.title}` : job.title;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="flex h-[min(88vh,780px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        aria-describedby={undefined}
      >
        <DialogHeader className="shrink-0 border-b border-border/60 px-5 py-3 pr-14">
          <DialogTitle className="flex items-center gap-1.5">
            <MapPin className="size-4 text-muted-foreground" />
            <span className="truncate">{workTitle}</span>
          </DialogTitle>
          <DialogDescription className="truncate text-xs">
            {locationLabel === "" ? "岗位尚未填写工作地点" : locationLabel}
          </DialogDescription>
        </DialogHeader>

        {settings === null ? (
          <div className="grid min-h-0 flex-1 place-items-center p-6 text-sm text-muted-foreground">
            {busy === "boot" ? "正在读取地图配置…" : "正在准备地图…"}
          </div>
        ) : !settings.hasApiKey ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="grid size-12 place-items-center rounded-full bg-muted">
              <KeyRound className="size-5 text-muted-foreground" />
            </div>
            <div className="max-w-md">
              <h3 className="text-sm font-medium">需要配置高德 Web 服务 Key</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                配置后可以在应用内查看公司位置、保存居住地，并计算公交 / 骑行 / 驾车通勤路线。
                高德新用户有一定的免费额度，Key 会用系统钥匙串加密保存在本机。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button onClick={onOpenSettings}>
                <KeyRound />
                去设置配置 Key
              </Button>
              {mapHref !== null && (
                <Button
                  variant="outline"
                  onClick={() => void window.goodjob.app.openExternal(mapHref).catch(() => {})}
                >
                  <ExternalLink />
                  在浏览器打开地图
                </Button>
              )}
            </div>
            {locationLabel !== "" && (
              <p className="text-xs text-muted-foreground">工作地点：{locationLabel}</p>
            )}
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_21rem]">
            <div className="relative min-h-[240px] min-w-0 overflow-hidden bg-muted/30">
              <div ref={mapContainerRef} className="absolute inset-0" />
              {busy === "boot" && (
                <div className="pointer-events-none absolute top-3 left-1/2 z-[1100] -translate-x-1/2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-popover/95 px-3 py-1.5 text-xs shadow-md ring-1 ring-foreground/5">
                    <LoaderCircle className="size-3.5 animate-spin" />
                    正在定位…
                  </span>
                </div>
              )}
              {busy === "route" && (
                <div className="pointer-events-none absolute top-3 left-1/2 z-[1100] -translate-x-1/2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-popover/95 px-3 py-1.5 text-xs shadow-md ring-1 ring-foreground/5">
                    <LoaderCircle className="size-3.5 animate-spin" />
                    正在规划路线…
                  </span>
                </div>
              )}
            </div>

            <aside className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto border-t border-border/60 p-4 md:border-t-0 md:border-l">
              <section className="grid gap-1.5">
                <h3 className="text-xs font-medium text-muted-foreground">工作地点</h3>
                <p className="text-sm leading-relaxed">
                  {workPlace !== null
                    ? workPlace.formattedAddress
                    : workAddress !== ""
                      ? workAddress
                      : "还没有可定位的工作地址，请先在岗位编辑里补详细工作地点。"}
                </p>
                {workAddress === "" && mapHref !== null && (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    这个岗位只有地图链接、没有文字地址；应用内定位需要地址，可先用外部地图打开。
                  </p>
                )}
                {mapHref !== null && (
                  <button
                    type="button"
                    className="inline-flex w-fit items-center gap-1 rounded-md text-xs text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    onClick={() => void window.goodjob.app.openExternal(mapHref).catch(() => {})}
                  >
                    <ExternalLink className="size-3" />
                    在外部地图打开
                  </button>
                )}
              </section>

              <section className="grid gap-3 border-t border-border/60 pt-4">
                <div className="flex items-center gap-1.5">
                  <Navigation className="size-3.5 text-muted-foreground" />
                  <h3 className="text-xs font-medium text-muted-foreground">我的通勤</h3>
                </div>

                <div ref={homeFieldRef} className="grid gap-1.5">
                  <Label htmlFor="commute-home-address">居住地址</Label>
                  <div className="relative">
                    <Input
                      id="commute-home-address"
                      value={homeDraft}
                      placeholder="如：杭州市西湖区文三路 100 号"
                      spellCheck={false}
                      autoComplete="off"
                      onFocus={() => setDropdownOpen(true)}
                      onClick={() => setDropdownOpen(true)}
                      onChange={(event) => {
                        setHomeDraft(event.target.value);
                        setNotice(null);
                        setError(null);
                        setDropdownOpen(true);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && canSave) void saveHome();
                      }}
                    />
                  {dropdownOpen && (
                    <div
                      className="absolute top-[calc(100%+4px)] right-0 left-0 z-[1200] max-h-48 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg"
                      role="listbox"
                      aria-label="已保存的居住地址"
                    >
                      {savedHomes.length === 0 ? (
                        <p className="px-2 py-2 text-[11px] leading-relaxed text-muted-foreground">
                          还没有保存的居住地址；输入完整地址后点「保存地址」。
                        </p>
                      ) : (
                        savedHomes.map((home) => {
                          const active = sameAddress(home.address, profile?.homeAddress ?? "");
                          return (
                            <div
                              key={home.address}
                              className={cn(
                                "flex items-center gap-1 rounded-md px-1",
                                active && "bg-accent/70",
                              )}
                            >
                              <button
                                type="button"
                                role="option"
                                aria-selected={active}
                                className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-1 py-1.5 text-left outline-none"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => void selectSavedHome(home)}
                              >
                                <span className="max-w-full truncate text-xs font-medium">
                                  {home.address}
                                </span>
                                <span className="text-[10px] text-muted-foreground">
                                  {home.city === "" ? "未知城市" : home.city}
                                  {active ? " · 当前居住地" : ""}
                                </span>
                              </button>
                              <button
                                type="button"
                                aria-label={`删除居住地址 ${home.address}`}
                                title="删除这个地址"
                                className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-destructive/10 hover:text-destructive focus-visible:ring-[3px] focus-visible:ring-ring/30"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void removeSavedHome(home.address);
                                }}
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    写完整地址（城市 + 街道 / 小区）定位更准；点「保存地址」定位校验成功后才保存。
                    已保存 {savedHomes.length} 个地址，点输入框可切换或删除。
                  </p>
                </div>

                <div className="grid gap-1.5">
                  <Label>常用交通方式</Label>
                  <div
                    className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1"
                    role="group"
                    aria-label="常用交通方式"
                  >
                    {COMMUTE_MODES.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        aria-pressed={mode === item.value}
                        disabled={busyCalculating || busy === "boot"}
                        className={cn(
                          "rounded-md px-2 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60",
                          mode === item.value
                            ? "bg-card text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        onClick={() => changeMode(item.value)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  {mode === "transit" && (
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      公共交通按早上 08:00 出发规划，避免受当前深夜停运时段影响。
                    </p>
                  )}
                </div>

                <Button type="button" disabled={!canSave} onClick={() => void saveHome()}>
                  {busy === "home" ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <Save />
                  )}
                  {busy === "home" ? "正在定位并保存…" : "保存地址"}
                </Button>

                {error !== null && (
                  <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{error}</span>
                  </div>
                )}
                {notice !== null && (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">{notice}</p>
                )}
              </section>

              <section className="grid gap-2 border-t border-border/60 pt-4">
                {crossCity && homePlace !== null && workPlace !== null ? (
                  <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-xs leading-relaxed">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                    <span>
                      居住地（{homePlace.city}）与工作地点（{workPlace.city}）不在同一城市，
                      不计算通勤路线。跨城市工作可能需要在工作城市另行找房。
                    </span>
                  </div>
                ) : visibleRoute !== null ? (
                  <div className="grid gap-1.5 rounded-xl bg-muted/40 p-3">
                    <div className="flex items-baseline gap-2">
                      <span className="text-lg font-semibold tracking-tight tabular-nums">
                        {formatMapDuration(visibleRoute.durationSeconds)}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatMapDistance(visibleRoute.distanceMeters)}
                      </span>
                      <span className="ml-auto text-[11px] text-muted-foreground">
                        {commuteModeLabel(visibleRoute.mode)}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed break-words">{visibleRoute.summary}</p>
                    {visibleRoute.legs.length > 0 && (
                      <ul className="mt-1 grid gap-1">
                        {visibleRoute.legs.map((leg, index) => {
                          const style = LEG_STYLES[leg.mode];
                          return (
                            <li
                              key={`${index}-${leg.mode}-${leg.name}`}
                              className="flex items-start gap-1.5 text-[11px] leading-relaxed"
                            >
                              <span
                                aria-hidden
                                className="mt-1 size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: style.color }}
                              />
                              <span className="min-w-0 break-words">
                                <span className="font-medium">
                                  {style.label}
                                  {leg.mode !== "walking" && leg.stations.length > 1
                                    ? ` · ${leg.stations.length} 站`
                                    : ""}
                                </span>
                                <span className="text-muted-foreground">
                                  {" · "}
                                  {leg.mode === "walking"
                                    ? formatMapDistance(leg.distanceMeters)
                                    : leg.name}
                                  {leg.mode === "walking" && leg.durationSeconds > 0
                                    ? ` · ${formatMapDuration(leg.durationSeconds)}`
                                    : ""}
                                </span>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {homePlace !== null && (
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        从 {homePlace.address}
                        {workPlace !== null
                          ? ` 到 ${workPlace.formattedAddress || workPlace.address}`
                          : ""}
                      </p>
                    )}
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      {visibleRoute.mode === "transit"
                        ? "公交路线按早上 08:00 出发规划（避免深夜停运时段影响）；"
                        : ""}
                      路线与耗时来自高德地图，仅供出行参考，请以实际路况为准。
                    </p>
                  </div>
                ) : busy === "boot" || busy === "route" ? (
                  <p className="text-xs text-muted-foreground">正在获取通勤路线…</p>
                ) : homePlace !== null && workPlace !== null ? (
                  <div className="grid gap-2">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      还没有通勤路线：可以重试一次，或切换交通方式 / 居住地址。
                    </p>
                    <Button type="button" variant="outline" size="sm" onClick={() => void retryRoute()}>
                      <RefreshCw />
                      重新计算通勤路线
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    输入完整居住地址后点「保存地址」，就会保存并按当前交通方式查看从家到公司的通勤路线。
                  </p>
                )}
              </section>
            </aside>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function homeFromProfile(profile: CommuteProfile): MapPlace | null {
  if (profile.homeAddress === "" || profile.homeLocation === null) return null;
  return {
    address: profile.homeAddress,
    formattedAddress: profile.homeAddress,
    location: profile.homeLocation,
    city: profile.homeCity,
  };
}

function sameAddress(a: string, b: string): boolean {
  return a.normalize("NFKC").toLowerCase().replace(/\s+/g, "") ===
    b.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

function findSavedHome(list: SavedHomeAddress[], address: string): SavedHomeAddress | null {
  return list.find((home) => sameAddress(home.address, address)) ?? null;
}

function upsertSavedHome(list: SavedHomeAddress[], home: SavedHomeAddress): SavedHomeAddress[] {
  const without = list.filter((item) => !sameAddress(item.address, home.address));
  return [...without, home];
}

function drawTransitLegs(
  layers: L.LayerGroup,
  route: CommuteRoute,
  bounds: L.LatLngExpression[],
): void {
  const stationMarkers = new Map<
    string,
    { name: string; point: GeoPoint; color: string; prominent: boolean }
  >();

  for (const leg of route.legs) {
    const style = LEG_STYLES[leg.mode];
    for (const line of leg.polylines) {
      if (line.length < 2) continue;
      const latlngs = line.map((point) => [point.lat, point.lng] as L.LatLngTuple);
      layers.addLayer(
        L.polyline(latlngs, {
          color: style.color,
          weight: style.weight,
          opacity: leg.mode === "walking" ? 0.85 : 0.9,
          dashArray: style.dash,
          lineCap: "round",
          lineJoin: "round",
        }),
      );
      bounds.push(...latlngs);
    }
    for (const station of leg.stations) {
      const key = `${station.name}|${station.location.lat.toFixed(5)},${station.location.lng.toFixed(5)}`;
      const existing = stationMarkers.get(key);
      const prominent = station.role !== "via";
      if (existing === undefined || (prominent && !existing.prominent)) {
        stationMarkers.set(key, {
          name: station.name,
          point: station.location,
          color: style.color,
          prominent,
        });
      }
      bounds.push([station.location.lat, station.location.lng]);
    }
  }

  for (const marker of stationMarkers.values()) {
    const latlng: L.LatLngTuple = [marker.point.lat, marker.point.lng];
    layers.addLayer(
      L.marker(latlng, {
        icon: stationIcon(marker.name, marker.color, marker.prominent),
        interactive: false,
        keyboard: false,
        zIndexOffset: marker.prominent ? 260 : 220,
      }),
    );
  }

  // 两条相邻且方式不同的段之间标出换乘点（步行 / 地铁 / 公交之间的切换）。
  for (let i = 1; i < route.legs.length; i += 1) {
    const prev = route.legs[i - 1];
    const next = route.legs[i];
    if (prev === undefined || next === undefined || prev.mode === next.mode) continue;
    const point = transferPoint(prev, next);
    if (point === null) continue;
    const latlng: L.LatLngTuple = [point.lat, point.lng];
    bounds.push(latlng);
    layers.addLayer(
      L.marker(latlng, {
        icon: transferIcon(prev.mode, next.mode),
        interactive: false,
        keyboard: false,
        zIndexOffset: 320,
      }),
    );
  }
}

function transferPoint(
  prev: CommuteRoute["legs"][number],
  next: CommuteRoute["legs"][number],
): GeoPoint | null {
  if (next.mode !== "walking" && next.from !== null) return next.from;
  if (prev.mode !== "walking" && prev.to !== null) return prev.to;
  return prev.to ?? next.from;
}

function stationIcon(name: string, color: string, prominent: boolean): L.DivIcon {
  const container = document.createElement("div");
  container.style.cssText = "position:relative;width:0;height:0;pointer-events:none;";
  const dot = document.createElement("span");
  const size = prominent ? 9 : 6;
  dot.style.cssText = [
    "position:absolute",
    `left:${-size / 2}px`,
    `top:${-size / 2}px`,
    `width:${size}px`,
    `height:${size}px`,
    "border-radius:9999px",
    "background:#fff",
    `border:2px solid ${color}`,
    "box-sizing:border-box",
    "box-shadow:0 0 0 1px rgba(15,23,42,.18)",
  ].join(";");
  const label = document.createElement("span");
  label.textContent = name;
  label.style.cssText = [
    "position:absolute",
    `left:${size / 2 + 3}px`,
    "top:-7px",
    "white-space:nowrap",
    `font-size:${prominent ? 11 : 10}px`,
    `font-weight:${prominent ? 600 : 400}`,
    "line-height:1",
    "padding:2px 4px",
    "border-radius:3px",
    "background:rgba(255,255,255,.92)",
    "color:#1f2937",
    "box-shadow:0 1px 2px rgba(15,23,42,.18)",
  ].join(";");
  container.append(dot, label);
  return L.divIcon({ className: "", html: container, iconSize: [0, 0] });
}

function transferIcon(prevMode: TransitLegMode, nextMode: TransitLegMode): L.DivIcon {
  const prev = LEG_STYLES[prevMode];
  const next = LEG_STYLES[nextMode];
  const container = document.createElement("div");
  container.style.cssText = "position:relative;width:0;height:0;pointer-events:none;";
  const badge = document.createElement("span");
  badge.textContent = "⇄";
  badge.style.cssText = [
    "position:absolute",
    "left:-9px",
    "top:-9px",
    "width:18px",
    "height:18px",
    "border-radius:9999px",
    `background:linear-gradient(90deg, ${prev.color} 0 50%, ${next.color} 50% 100%)`,
    "color:#fff",
    "font-size:11px",
    "font-weight:700",
    "line-height:1",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    "border:2px solid #fff",
    "box-sizing:border-box",
    "box-shadow:0 1px 4px rgba(15,23,42,.35)",
  ].join(";");
  const label = document.createElement("span");
  label.textContent = `换乘 · ${prev.label} → ${next.label}`;
  label.style.cssText = [
    "position:absolute",
    "left:13px",
    "top:-9px",
    "white-space:nowrap",
    "font-size:11px",
    "font-weight:600",
    "line-height:1.2",
    "padding:3px 6px",
    "border-radius:9999px",
    "background:#111827",
    "color:#fff",
    "box-shadow:0 1px 3px rgba(15,23,42,.3)",
  ].join(";");
  container.append(badge, label);
  return L.divIcon({ className: "", html: container, iconSize: [0, 0] });
}
