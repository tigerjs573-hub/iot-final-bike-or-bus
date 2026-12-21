"""
따릉이 vs 버스: 수집 데이터 분석 (11장 pandas DataFrame + 10장 matplotlib)

맥 수집기(scripts/collect.mjs)가 쌓은 CSV를 읽어 세 가지를 계산한다.
  1. 같은 출발·도착 구간에서 시각마다 따릉이와 버스 중 어느 쪽이 빠른지
  2. 따릉이 재고: 서울 전체 빈 대여소 비율, 자전거가 1~2대인 대여소가 10분 안에 비는 비율
  3. 버스 첫 차 대기 시간 (정류장에 서 있을 때 다음 버스까지 남은 예측 시간)
계산 규칙은 웹(app/lib/compare.ts)과 같은 가정값을 쓰되, 거리는 직선 × 1.3으로 어림하고 기울기는 넣지 않는다.
외부 API는 부르지 않는다.

실행 (pandas·matplotlib가 있는 파이썬, 저장소 폴더에서):
  python analysis/analyze.py --until "2026-12-21 10:00" --out 결과폴더
결과: 결과폴더/results.json, fig1~fig3 PNG
"""
import argparse
import glob
import json
import os
import time

import matplotlib
import numpy as np
import pandas as pd

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

# 수집기(scripts/collect.mjs)가 CSV를 쌓는 폴더. 용량이 커서 저장소에는 올리지 않는다
DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")

# 웹(app/lib/compare.ts의 ASSUME)과 같은 값
ASSUME = dict(
    detour=1.3,  # 직선거리 → 실제 길 거리
    walkKmh=4.5,
    bikeKmh=13,
    bikeDockMin=1,  # 대여·반납
    stationRadiusM=700,  # 따릉이 대여소를 찾는 거리 (위도·경도 사각형)
    stopRadiusM=500,  # 버스 정류장을 찾는 거리
    busKmh=15,  # 같은 차량 예측을 못 찾았을 때 타는 시간
    busCatchMin=1,  # 버스보다 1분 먼저 정류장에 닿아야 탄다
    closeMin=2,  # 차이가 2분 안이면 '비슷'
)
UNUSABLE = "운행종료|회차대기|출발대기"  # 예측이 멈춰 있거나 쉬는 시간이 빠진 상태

# 분석할 구간: (노선, 탈 정류장 순번, 내릴 정류장 순번, 구간 성격)
# 고른 기준: 수집 노선(7016·7611) 위 같은 방향, 직선 1~4km, 양 끝 서울, 정류장 9개 이하(같은 차량 예측을 맞추기 쉽게),
# 웹 규칙으로 찾으면 이 구간을 갈아타지 않고 가는 서울 버스가 수집 노선뿐인 곳 (그래야 웹이 고를 버스와 같다)
PAIRS = [
    ("7611", 43, 49, "버스가 한강 다리를 곧게 건너는 구간"),
    ("7016", 24, 32, "출발지 대여소가 자주 비는 구간"),
    ("7016", 76, 81, "짧은 구간"),
    ("7016", 31, 38, "버스가 크게 돌아가는 구간"),
]

BANDS = ["주말 낮(7~19시)", "주말 밤(19~24시)", "월 출근길(7~9시 반)"]
SUNDAY, MONDAY = pd.Timestamp("2026-12-20"), pd.Timestamp("2026-12-21")  # 수집 기간(12/19 밤~12/21 아침) 안의 일·월요일
BIKE_C, BUS_C = "#059669", "#a21caf"  # 웹 지도 색 (따릉이 평지, 버스)
INK, INK2, GRID, NEUTRAL = "#191919", "#666666", "#e7e7e7", "#c2c2c2"


# ---------------------------------------------------------------- 읽기
def read_csvs(kind, until, **kw):
    """data/kind_날짜.csv를 모두 읽어 하나의 DataFrame으로. until 이후 행은 버린다"""
    frames = []
    for path in sorted(glob.glob(f"{DATA}/{kind}_*.csv")):
        if path[-14:-4] > until.strftime("%Y-%m-%d"):
            continue
        df = pd.read_csv(path, on_bad_lines="skip", **kw)
        with open(path, "rb") as f:
            f.seek(-1, os.SEEK_END)
            if f.read(1) != b"\n":  # 수집기가 쓰는 중이면 마지막 줄이 잘려 있다
                df = df.iloc[:-1]
        frames.append(df)
    df = pd.concat(frames, ignore_index=True)
    df["t"] = pd.to_datetime(df.collected_at.str.slice(0, 19), format="%Y-%m-%dT%H:%M:%S")  # 한국 시각
    return df[df.t < until].drop(columns="collected_at")


def load(until):
    arr = read_csvs("bus_arrivals", until, usecols=["collected_at", "route_nm", "sta_ord", "ars_id", "st_nm", "veh_id1",
                                                    "tra_time1", "arrmsg1", "veh_id2", "tra_time2"],
                    dtype={"route_nm": str, "ars_id": str, "veh_id1": str, "veh_id2": str})
    # 한 번 수집에 노선 정류장 전부가 와야 한다 (쓰는 중에 읽은 수집은 버린다)
    full = arr.groupby(["t", "route_nm"]).sta_ord.transform("size")
    arr = arr[full == arr.groupby("route_nm").sta_ord.transform("max")]

    bike = read_csvs("bike_status", until, usecols=["collected_at", "station_id", "name", "bikes", "lat", "lon"],
                     dtype={"station_id": "category", "name": "category"})
    n = bike.groupby("t").size()
    bike = bike[bike.t.isin(n[n >= 0.9 * n.median()].index)]  # 일부만 쓰인 수집은 버린다

    stops = pd.read_csv(f"{DATA}/route_stations_all.csv", dtype={"route_id": str, "route_nm": str, "route_type": str, "ars_id": str})
    stops = stops.sort_values(["route_id", "seq"])
    stops["cum_m"] = stops.groupby("route_id").full_sect_dist.cumsum()  # 첫 정류장부터 누적 거리
    # 웹 findBusCandidates와 같은 조건: 정류장 번호 5자리, 시티투어버스(10)·한강버스(14) 제외
    stops = stops[stops.ars_id.fillna("").str.fullmatch(r"\d{5}") & ~stops.route_type.isin(["10", "14"])]
    return arr, bike, stops


# ---------------------------------------------------------------- 공통 계산
def km(lat1, lon1, lat2, lon2):
    """하버사인 직선거리 (웹 distanceKm과 같은 식)"""
    r = np.pi / 180
    h = np.sin((lat2 - lat1) * r / 2) ** 2 + np.cos(lat1 * r) * np.cos(lat2 * r) * np.sin((lon2 - lon1) * r / 2) ** 2
    return 2 * 6371 * np.arcsin(np.sqrt(h))


def walk_min(d_km):
    return d_km * ASSUME["detour"] / ASSUME["walkKmh"] * 60


def ride_min(d_km):
    return d_km * ASSUME["detour"] / ASSUME["bikeKmh"] * 60


def in_box(df, lat, lon, m, la="lat", lo="lon"):
    """웹 data.ts box()와 같은 사각형 (위도 1도 ≈ 111km, 서울 경도 1도 ≈ 88km)"""
    return df[df[la].between(lat - m / 111000, lat + m / 111000) & df[lo].between(lon - m / 88000, lon + m / 88000)]


def js_round(x):
    return np.floor(np.asarray(x, dtype=float) + 0.5)  # 자바스크립트 Math.round와 같게 (.5는 올림)


def band_of(t):
    h = t.dt.hour + t.dt.minute / 60
    wk = t.dt.dayofweek >= 5
    return pd.Series(np.select([wk & (h >= 7) & (h < 19), wk & (h >= 19), ~wk & (h >= 7) & (h < 9.5)], BANDS, "그 밖"), index=t.index)


def q(s, p):
    return None if len(s) == 0 else round(float(np.percentile(s, p)), 1)


# ---------------------------------------------------------------- 1. 같은 구간, 시각마다 빠른 쪽
def place_points(stops, stations, route, a, b):
    """출발·도착점 = 정류장과 가장 가까운 따릉이 대여소의 가운데 (어느 쪽도 걷기 0분이 되지 않게)"""
    r = stops[stops.route_nm == route].set_index("seq")
    pts = []
    for seq in (a, b):
        s = r.loc[seq]
        d = km(s.gps_y, s.gps_x, stations.lat.values, stations.lon.values)
        st = stations.iloc[int(np.argmin(d))]
        pts.append(dict(lat=(s.gps_y + st.lat) / 2, lon=(s.gps_x + st.lon) / 2, stop=s.station_nm, station=str(st.nm),
                        gap_m=round(float(d.min()) * 1000)))
    return pts


def bus_candidates(stops, o, d):
    """웹 findBusCandidates + bestPerRoute: 두 곳 근처를 같은 방향으로 지나는 노선마다 점수가 가장 좋은 정류장 쌍"""
    m = ASSUME["stopRadiusM"]
    A = in_box(stops, o["lat"], o["lon"], m, "gps_y", "gps_x")
    B = in_box(stops, d["lat"], d["lon"], m, "gps_y", "gps_x")
    j = A.merge(B, on=["route_id", "route_nm"], suffixes=("_a", "_b"))
    j = j[(j.seq_b > j.seq_a) & (j.direction_a == j.direction_b)].copy()
    straight = km(o["lat"], o["lon"], d["lat"], d["lon"])
    j["ride_km"] = (j.cum_m_b - j.cum_m_a) / 1000
    j = j[(j.ride_km > 0) & (j.ride_km <= straight * 3)]
    j["walk_to"] = walk_min(km(o["lat"], o["lon"], j.gps_y_a, j.gps_x_a))
    j["walk_from"] = walk_min(km(j.gps_y_b, j.gps_x_b, d["lat"], d["lon"]))
    j["score"] = j.walk_to + j.walk_from + j.ride_km / ASSUME["busKmh"] * 60
    return j.sort_values("score").groupby("route_nm").head(1)


def bus_times(arr, c, catch_min, strict):
    """웹 catchableBus + evalBus를 수집 시각마다. strict=False면 배포본(fab47f0) 규칙"""
    x = arr[arr.route_nm == c.route_nm]
    A = x[x.sta_ord == c.seq_a].set_index("t")
    B = x[x.sta_ord == c.seq_b].set_index("t")
    j = A.join(B, lsuffix="_a", rsuffix="_b", how="inner")
    walk_sec = (c.walk_to + catch_min) * 60
    if strict:  # 작업본: 첫 버스가 쉬는 상태면 그 정류장 정보는 안 쓴다. 내릴 곳이 회차대기면 사이에 종점이 있다
        bad = j.arrmsg1_a.str.contains(UNUSABLE, na=False) | j.arrmsg1_b.str.contains("회차대기", na=False)
    else:  # 배포본: 운행종료만 거른다
        bad = j.arrmsg1_a.str.contains("운행종료", na=False)
    # 두 번째 버스 상태(arrmsg2)는 수집하지 않아 거르지 못한다 (배포본과 같다)
    ok1 = (j.veh_id1_a.fillna("0") != "0") & (j.tra_time1_a > 0) & (j.tra_time1_a >= walk_sec)
    ok2 = (j.veh_id2_a.fillna("0") != "0") & (j.tra_time2_a > 0) & (j.tra_time2_a >= walk_sec)
    has = (ok1 | ok2) & ~bad
    veh = np.where(ok1, j.veh_id1_a, j.veh_id2_a)
    sec = np.where(ok1, j.tra_time1_a, j.tra_time2_a).astype(float)
    # 타는 시간: 같은 차량이 내릴 정류장에 닿는 예측 − 탈 정류장 예측 (내릴 정류장 목록에 그 차가 없으면 NaN)
    sec_b = np.where(j.veh_id1_b == veh, j.tra_time1_b, np.where(j.veh_id2_b == veh, j.tra_time2_b, 0)).astype(float)
    return pd.DataFrame(dict(wait=np.where(has, sec / 60 - c.walk_to, np.nan),
                             ride_api=np.where(has & (sec_b > sec), (sec_b - sec) / 60, np.nan),
                             status=np.where(has, "ok", np.where(bad, "쉬는 상태", "탈 수 있는 버스 없음"))),
                        index=j.index)


def bike_times(bike, stations, o, d):
    """웹 pickStations를 수집 시각마다: 자전거가 있는 대여소 × 반납 대여소 중 걷기+1분+타기+걷기가 가장 짧은 짝"""
    m = ASSUME["stationRadiusM"]
    A = in_box(stations, o["lat"], o["lon"], m)
    B = in_box(stations, d["lat"], d["lon"], m)
    walk_a = walk_min(km(o["lat"], o["lon"], A.lat.values, A.lon.values))
    walk_b = walk_min(km(B.lat.values, B.lon.values, d["lat"], d["lon"]))
    rest = ride_min(km(A.lat.values[:, None], A.lon.values[:, None], B.lat.values[None, :], B.lon.values[None, :])) + walk_b[None, :]
    rest[A.index.values[:, None] == B.index.values[None, :]] = np.inf  # 빌린 곳에 바로 반납하는 짝은 뺀다
    cost = walk_a + ASSUME["bikeDockMin"] + rest.min(axis=1)  # 빌리는 대여소마다 가장 좋은 합계
    sub = bike[bike.station_id.isin(A.index)]
    stock = sub.pivot_table(index="t", columns="station_id", values="bikes", aggfunc="first").reindex(columns=A.index)
    avail = stock.fillna(0).values > 0
    total = np.where(avail, cost[None, :], np.inf).min(axis=1)
    nearest = A.index[int(np.argmin(walk_a))]
    return pd.DataFrame(dict(bike=np.where(np.isfinite(total), total, np.nan),
                             extra=np.where(np.isfinite(total), total - cost.min(), np.nan),  # 빈 대여소 때문에 더 걸린 분
                             nearest_empty=stock[nearest].fillna(0).values == 0,
                             n_start=len(A), n_end=len(B)),
                        index=stock.index)


# 결과를 세 가지 규칙으로 낸다. 그래프와 본문 숫자는 '분석'
#  분석:   작업본 버스 규칙 + 차량을 못 맞춘 타는 시간은 같은 구간·같은 시간대에 맞춘 예측의 중앙값
#  웹작업본: 작업본 규칙 그대로 (못 맞추면 거리 ÷ 15km/h)
#  웹배포본: 배포본(fab47f0) 규칙 그대로 (1분 여유 없음, 운행종료만 거름, 못 맞추면 거리 ÷ 15km/h)
RULES = (("분석", ASSUME["busCatchMin"], True, "median"), ("웹작업본", ASSUME["busCatchMin"], True, "kmh"),
         ("웹배포본", 0, False, "kmh"))


def compare_pair(arr, bike, stops, stations, spec):
    route, a, b, kind = spec
    o, d = place_points(stops, stations, route, a, b)
    cands = bus_candidates(stops, o, d)
    tracked = cands[cands.route_nm == route]
    if tracked.empty:
        raise SystemExit(f"{route} {a}→{b}: 웹 규칙으로 이 노선을 찾지 못함. 구간을 다시 고른다")
    c = tracked.iloc[0]
    bt = bike_times(bike, stations, o, d)
    kmh_ride = c.ride_km / ASSUME["busKmh"] * 60
    out = {}
    for rule, catch, strict, fill in RULES:
        df = pd.merge_asof(bus_times(arr, c, catch, strict).sort_index(), bt.sort_index(), left_index=True, right_index=True,
                           direction="backward", tolerance=pd.Timedelta("10min"))
        df = df[df.n_start.notna()].copy()  # 따릉이 수집이 시작되기 전(12/19 22:02 전)이나 빠진 때는 비교하지 않는다
        df["band"] = band_of(df.index.to_series())
        df["api_ride"] = df.ride_api.notna()
        if fill == "median":  # 같은 시간대 중앙값 (맞춘 예측이 5개 미만이면 이 구간 전체 중앙값)
            med = df.groupby("band").ride_api.agg(["median", "count"])
            alt = df.band.map(med["median"].where(med["count"] >= 5)).fillna(df.ride_api.median())
            df["ride"] = df.ride_api.fillna(alt).fillna(kmh_ride)
        else:
            df["ride"] = df.ride_api.fillna(kmh_ride)
        df["bus"] = c.walk_to + df.wait + df.ride + c.walk_from  # 탈 버스가 없으면 wait가 NaN이라 합계도 NaN
        gap = js_round(df.bike) - js_round(df.bus)  # 웹 결론과 같이 반올림한 분끼리 뺀다
        df["gap"] = gap
        df["who"] = np.select([df.bus.isna(), df.bike.isna(), gap <= -(ASSUME["closeMin"] + 1), gap >= ASSUME["closeMin"] + 1],
                              ["탈 버스 없음", "따릉이 없음", "따릉이 빠름", "버스 빠름"], "비슷(2분 이내)")
        out[rule] = df
    straight = km(o["lat"], o["lon"], d["lat"], d["lon"])
    m = out["분석"]
    info = dict(
        name=f"{c.station_nm_a} → {c.station_nm_b}", route=route, kind=kind,
        straight_km=round(float(straight), 2), bus_ride_km=round(float(c.ride_km), 2), stops_between=int(c.seq_b - c.seq_a),
        board=dict(seq=int(c.seq_a), stop=c.station_nm_a, ars=c.ars_id_a), alight=dict(seq=int(c.seq_b), stop=c.station_nm_b, ars=c.ars_id_b),
        origin=dict(lat=round(o["lat"], 6), lon=round(o["lon"], 6), rule=f"{o['stop']} 정류장과 대여소 '{o['station']}'({o['gap_m']}m 떨어짐)의 가운데"),
        dest=dict(lat=round(d["lat"], 6), lon=round(d["lon"], 6), rule=f"{d['stop']} 정류장과 대여소 '{d['station']}'({d['gap_m']}m 떨어짐)의 가운데"),
        walk_to_stop_min=round(float(c.walk_to), 1), walk_from_stop_min=round(float(c.walk_from), 1),
        bike_stations_near=dict(start=int(bt.n_start.iloc[0]), end=int(bt.n_end.iloc[0])),
        other_routes_web_would_check=sorted(set(cands.route_nm) - {route}),
        bus_ride_min=dict(api_median=q(m.ride_api.dropna(), 50), api_p90=q(m.ride_api.dropna(), 90), api_n=int(m.ride_api.notna().sum()),
                          web_15kmh=round(float(kmh_ride), 1),
                          api_implied_kmh=None if m.ride_api.notna().sum() == 0 else round(float(c.ride_km / (m.ride_api.median() / 60)), 1)),
    )
    return info, out


def changes(who):
    """3분 이상 빠른 쪽이 따릉이↔버스로 몇 번 바뀌었나 ('비슷'은 건너뛴다)"""
    clear = who[who.isin(["따릉이 빠름", "버스 빠름"])]
    return max(int((clear != clear.shift()).sum()) - 1, 0)


def summarize_pair(df):
    res = {}
    for bnd in BANDS + ["전체"]:
        x = df if bnd == "전체" else df[df.band == bnd]
        both = x.dropna(subset=["bus", "bike"])
        cnt = x.who.value_counts()
        res[bnd] = dict(
            n=int(len(x)), n_compared=int(len(both)),
            count={k: int(cnt.get(k, 0)) for k in ["따릉이 빠름", "비슷(2분 이내)", "버스 빠름", "탈 버스 없음", "따릉이 없음"]},
            bike_faster_pct=None if both.empty else round(100 * float((both.who == "따릉이 빠름").mean()), 1),
            bus_faster_pct=None if both.empty else round(100 * float((both.who == "버스 빠름").mean()), 1),
            similar_pct=None if both.empty else round(100 * float((both.who == "비슷(2분 이내)").mean()), 1),
            gap_bike_minus_bus_min=dict(p10=q(both.gap, 10), median=q(both.gap, 50), p90=q(both.gap, 90)),
            bus_total_min=dict(median=q(both.bus, 50), p90=q(both.bus, 90)),
            bike_total_min=dict(median=q(both.bike, 50), p90=q(both.bike, 90)),
            bus_wait_min=dict(median=q(both.wait, 50), p90=q(both.wait, 90)),
            bus_ride_matched_pct=None if both.empty else round(100 * float(both.api_ride.mean()), 1),  # 같은 차량 예측으로 잰 비율
            winner_changes=changes(both.who),
            nearest_station_empty_pct=None if x.bike.isna().all() else round(100 * float(x.nearest_empty.mean()), 1),
            extra_walk_pct=None if both.empty else round(100 * float((both.extra > 0.05).mean()), 1),
            extra_walk_min_when_any=q(both.extra[both.extra > 0.05], 50),
        )
    return res


# ---------------------------------------------------------------- 2. 따릉이 재고
def bike_stock(bike):
    zero = bike.assign(z=bike.bikes == 0).groupby("t").z.mean() * 100  # 수집마다 0대 대여소 비율(%)
    by_band = {bnd: dict(n_snapshots=int((band_of(zero.index.to_series()) == bnd).sum()),
                         mean_pct=round(float(zero[band_of(zero.index.to_series()) == bnd].mean()), 1))
               for bnd in BANDS}
    # 자전거가 k대인 대여소가 10분 뒤 0대가 된 비율 (웹 lowStock 근거)
    piv = bike.pivot_table(index="t", columns="station_id", values="bikes", aggfunc="first", observed=True)
    later = piv.shift(-2)  # 5분 간격이라 두 칸 뒤 = 10분 뒤
    dt = (piv.index.to_series().shift(-2) - piv.index.to_series()).dt.total_seconds()
    keep = dt.between(540, 660).values  # 수집이 빠진 곳은 건너뛴다
    now, nxt = piv.values[keep], later.values[keep]
    bnd = band_of(piv.index.to_series())[keep].values
    low = {}
    weekend = (piv.index[keep].dayofweek >= 5)
    for name, mask in (("주말 전체(토·일)", weekend), ("월 출근길(7~9시 반)", bnd == BANDS[2])):
        a, b = now[mask].ravel(), nxt[mask].ravel()
        ok = ~np.isnan(a) & ~np.isnan(b)
        a, b = a[ok], b[ok]
        low[name] = {f"{k}대": dict(n=int((a == k).sum()), to_zero_pct=round(100 * float((b[a == k] == 0).mean()), 2) if (a == k).any() else None)
                     for k in (1, 2, 3, 4)}
        low[name]["5대 이상"] = dict(n=int((a >= 5).sum()), to_zero_pct=round(100 * float((b[a >= 5] == 0).mean()), 2))
    return zero, dict(stations=int(bike.station_id.nunique()), snapshots=int(zero.size), zero_pct_by_band=by_band, low_stock_10min=low)


# ---------------------------------------------------------------- 3. 버스 첫 차 대기
def bus_wait(arr, key_stops):
    x = arr[(arr.ars_id != "35331")].copy()  # 서울 밖 정류장(은평공영차고지)은 뺀다
    x["usable"] = ~x.arrmsg1.str.contains(UNUSABLE, na=False) & (x.veh_id1.fillna("0") != "0") & (x.tra_time1 > 0)
    x["wait"] = x.tra_time1 / 60
    x["band"] = band_of(x.t)
    night = x.t.dt.hour.between(1, 3)  # 0시대는 첫 N26이 아직 오는 중이라(대기 중앙값 약 30분) 뺀다
    res = {}
    for route in ["7016", "7611"]:
        r = x[x.route_nm == route]
        res[route] = {bnd: dict(n=int(r[(r.band == bnd) & r.usable].shape[0]),
                                unusable_pct=round(100 * float(1 - r[r.band == bnd].usable.mean()), 1) if (r.band == bnd).any() else None,
                                median=q(r[(r.band == bnd) & r.usable].wait, 50), p90=q(r[(r.band == bnd) & r.usable].wait, 90))
                      for bnd in BANDS}
    n26 = x[(x.route_nm == "N26") & night]
    res["N26 심야(1~4시)"] = dict(n=int(n26.usable.sum()), unusable_pct=round(100 * float(1 - n26.usable.mean()), 1) if len(n26) else None,
                                 median=q(n26[n26.usable].wait, 50), p90=q(n26[n26.usable].wait, 90))
    per_stop = {}
    for route, seq, nm in key_stops:
        r = x[(x.route_nm == route) & (x.sta_ord == seq)]
        per_stop[f"{route} {nm}"] = {bnd: dict(n=int(r[(r.band == bnd) & r.usable].shape[0]),
                                              median=q(r[(r.band == bnd) & r.usable].wait, 50),
                                              p90=q(r[(r.band == bnd) & r.usable].wait, 90)) for bnd in BANDS}
    res["탈 정류장별"] = per_stop
    return res, x


# ---------------------------------------------------------------- 그래프
def setup_fonts():
    for f in ("/System/Library/Fonts/AppleSDGothicNeo.ttc", "/System/Library/Fonts/Supplemental/AppleGothic.ttf"):
        if os.path.exists(f):
            font_manager.fontManager.addfont(f)
            plt.rcParams["font.family"] = font_manager.FontProperties(fname=f).get_name()
            break
    plt.rcParams.update({"axes.unicode_minus": False, "font.size": 13, "axes.edgecolor": NEUTRAL, "axes.labelcolor": INK2,
                         "xtick.color": INK2, "ytick.color": INK2, "axes.spines.top": False, "axes.spines.right": False})


def new_fig():
    return plt.subplots(figsize=(8, 4.5), dpi=200)  # 1600×900 (16:9 슬라이드)


def title(fig, main, sub):
    fig.text(0.02, 0.965, main, fontsize=17, fontweight="bold", color=INK, va="top")
    fig.text(0.02, 0.885, sub, fontsize=11, color=INK2, va="top")


def fig_timeline(df, info, start, end, path):
    """한 구간의 시각별 따릉이·버스 합계 시간 (메시지: 같은 구간도 몇 분 사이에 빠른 쪽이 바뀐다)"""
    x = df[(df.index >= start) & (df.index < end)].dropna(subset=["bus", "bike"])
    fig, ax = new_fig()
    fig.subplots_adjust(left=0.08, right=0.85, top=0.74, bottom=0.11)
    ax.fill_between(x.index, x.bus, x.bike, where=(x.bus < x.bike).values, interpolate=True, color=BUS_C, alpha=0.13, linewidth=0)
    ax.fill_between(x.index, x.bus, x.bike, where=(x.bike < x.bus).values, interpolate=True, color=BIKE_C, alpha=0.13, linewidth=0)
    up = x.bus.iloc[-1] >= x.bike.iloc[-1]  # 끝 이름표가 겹치지 않게 위·아래로 벌린다
    for s, c, nm, dy in ((x.bus, BUS_C, f"버스 {info['route']}", 9 if up else -9), (x.bike, BIKE_C, "따릉이", -9 if up else 9)):
        ax.plot(x.index, s, color=c, linewidth=2, marker="o", markersize=3.5)
        ax.annotate("●", (x.index[-1], s.iloc[-1]), xytext=(8, dy), textcoords="offset points", color=c, fontsize=10, va="center")  # 이름표 옆 색 점
        ax.annotate(nm, (x.index[-1], s.iloc[-1]), xytext=(20, dy), textcoords="offset points", color=INK, fontsize=13, fontweight="bold", va="center")
    ax.set_ylabel("출발→도착 걸리는 시간(분)")
    ax.set_ylim(0, max(x.bus.max(), x.bike.max()) * 1.12)
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    ax.xaxis.set_major_formatter(matplotlib.dates.DateFormatter("%H:%M"))
    cnt = x.who.value_counts()
    head = "같은 구간도 몇 분 사이에 빠른 쪽이 바뀐다" if changes(x.who) >= 2 else "이 구간은 이 시간대에 빠른 쪽이 거의 그대로였다"
    title(fig, head,
          f"{info['name']} ({info['route']}번, 직선 {info['straight_km']}km) · {start:%m/%d} {start:%H:%M}~{x.index[-1]:%H:%M} 3분마다 {len(x)}번 계산\n"
          f"따릉이가 3분 이상 빠름 {cnt.get('따릉이 빠름', 0)}번 · 2분 이내 {cnt.get('비슷(2분 이내)', 0)}번 · 버스가 3분 이상 빠름 {cnt.get('버스 빠름', 0)}번")
    fig.savefig(path)
    plt.close(fig)


SHARE_CATS = [("따릉이 빠름", BIKE_C, "white", "따릉이가 3분 이상 빠름"), ("비슷(2분 이내)", "#d4d4d4", INK, "2분 이내"),
              ("버스 빠름", BUS_C, "white", "버스가 3분 이상 빠름")]


def fig_share(pairs, path):
    """구간 × 시간대별로 어느 쪽이 빨랐는지 비율 (메시지: 구간에 따라 빠른 쪽이 다르다)"""
    fig, axes = plt.subplots(2, 2, figsize=(8, 4.5), dpi=200, sharex=True)
    fig.subplots_adjust(left=0.14, right=0.98, top=0.71, bottom=0.07, hspace=0.62, wspace=0.28)
    major = []
    for ax, (info, df) in zip(axes.ravel(), pairs):
        both = df.dropna(subset=["bus", "bike"])
        major.append((both.who == "버스 빠름").mean() > (both.who == "따릉이 빠름").mean())
        for y, bnd in enumerate(BANDS):
            x = both[both.band == bnd]
            share = x.who.value_counts(normalize=True)
            left = 0
            for cat, col, tc, _ in SHARE_CATS:
                w = float(share.get(cat, 0)) * 100
                if w > 0:
                    ax.barh(y, w, left=left, color=col, height=0.78, edgecolor="white", linewidth=1)
                    if w >= 12:
                        ax.text(left + w / 2, y, f"{w:.0f}", ha="center", va="center", color=tc, fontsize=9)
                left += w
            if x.empty:
                ax.text(50, y, "자료 없음", ha="center", va="center", color=INK2, fontsize=9)
        ax.set_yticks(range(len(BANDS)), [b.split("(")[0] for b in BANDS], fontsize=9)
        ax.invert_yaxis()
        ax.set_xlim(0, 100)
        ax.set_xticks([0, 50, 100], ["0%", "50%", "100%"], fontsize=8.5)
        ax.tick_params(axis="y", length=0)
        ax.spines["left"].set_visible(False)
        ax.set_title(f"{info['name']}  {info['route']}번 · {info['straight_km']}km\n{info['kind']}", fontsize=9.5, color=INK, loc="left")
    for k, (_, col, _, label) in enumerate(SHARE_CATS):
        fig.patches.append(matplotlib.patches.Rectangle((0.02 + k * 0.27, 0.835), 0.02, 0.032, color=col, transform=fig.transFigure))
        fig.text(0.02 + k * 0.27 + 0.027, 0.851, label, fontsize=10.5, color=INK, va="center")
    head = "구간에 따라 빠른 쪽이 다르다" if 0 < sum(major) < len(major) else "시간대별로 어느 쪽이 빨랐나"
    fig.text(0.02, 0.975, head, fontsize=17, fontweight="bold", color=INK, va="top")
    fig.text(0.98, 0.975, "막대 안 숫자 = %, 3분마다 계산", fontsize=9, color=INK2, va="top", ha="right")
    fig.savefig(path)
    plt.close(fig)


def fig_zero(zero, n_stations, path):
    """서울 전체 빈 대여소 비율, 일요일 vs 월요일 같은 시각. 출근길 평균을 돌려준다"""
    z = zero.to_frame("pct")
    z["day"] = z.index.normalize()
    z["h"] = z.index.hour + z.index.minute / 60
    sun, mon = (z[(z.day == d) & z.h.between(7, 9.5, inclusive="left")].pct for d in (SUNDAY, MONDAY))
    stat = dict(sunday_7_930_mean=round(float(sun.mean()), 1), monday_7_930_mean=round(float(mon.mean()), 1) if len(mon) else None,
                monday_peak=round(float(mon.max()), 1) if len(mon) else None, monday_peak_at=str(mon.idxmax()) if len(mon) else None,
                n_sunday=int(len(sun)), n_monday=int(len(mon)))
    fig, ax = new_fig()
    fig.subplots_adjust(left=0.08, right=0.84, top=0.76, bottom=0.11)
    for day, nm, col in ((SUNDAY, "일요일", "#8a8a8a"), (MONDAY, "월요일", BIKE_C)):
        s = z[z.day == day]
        if s.empty:
            continue
        ax.plot(s.h, s.pct, color=col, linewidth=2)
        ax.annotate("●", (s.h.iloc[-1], s.pct.iloc[-1]), xytext=(6, 0), textcoords="offset points", color=col, fontsize=10, va="center")
        ax.annotate(nm, (s.h.iloc[-1], s.pct.iloc[-1]), xytext=(18, 0), textcoords="offset points", color=INK, fontsize=12, fontweight="bold", va="center")
    ax.set_ylim(0, z.pct.max() * 1.15)
    ax.axvspan(7, 9.5, color="#f2f2f2", zorder=0)
    ax.text(8.25, ax.get_ylim()[1], "출근길", ha="center", va="bottom", color=INK2, fontsize=10)
    ax.set_xlim(0, 24)
    ax.set_xticks(range(0, 25, 3), [f"{h}시" for h in range(0, 25, 3)])
    ax.set_ylabel("자전거 0대인 대여소 비율(%)")
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    m, s_ = stat["monday_7_930_mean"], stat["sunday_7_930_mean"]
    head = ("월요일 출근길에 빈 대여소가 늘었다" if m and m > s_ * 1.15 else "월요일 출근길에 빈 대여소가 줄었다" if m and m < s_ * 0.85
            else "출근길과 주말의 빈 대여소 비율")
    sub = f"서울 따릉이 대여소 {n_stations:,}곳, 5분마다 수집 · 7~9시 반 평균: 일요일 {s_}%"
    if m:
        sub += f", 월요일 {m}% (가장 높을 때 {stat['monday_peak']}%)"
    title(fig, head, sub)
    fig.savefig(path)
    plt.close(fig)
    return stat


# ---------------------------------------------------------------- 자체 점검
def self_check():
    """핵심 규칙이 웹과 같게 동작하는지 작은 가짜 자료로 확인한다"""
    assert abs(km(37.5, 127.0, 37.5, 127.0)) < 1e-12 and abs(km(37.0, 127.0, 38.0, 127.0) - 111.19) < 0.01
    assert js_round(2.5) == 3 and js_round(2.49) == 2
    t = pd.Timestamp("2026-12-21 08:00")
    row = dict(t=t, route_nm="X", ars_id="00000", st_nm="", arrmsg1="2분후[1번째 전]")
    # 첫 버스는 2분 뒤(걸어서 3분 + 여유 1분이라 못 탐), 두 번째 버스 v2는 10분 뒤. 내릴 곳에는 v2가 18분 뒤
    fake = pd.DataFrame([dict(row, sta_ord=1, veh_id1="v1", tra_time1=120, veh_id2="v2", tra_time2=600),
                         dict(row, sta_ord=5, veh_id1="v1", tra_time1=500, veh_id2="v2", tra_time2=1080)])
    c = pd.Series(dict(route_nm="X", seq_a=1, seq_b=5, walk_to=3.0, ride_km=2.0))
    r = bus_times(fake, c, ASSUME["busCatchMin"], True).iloc[0]
    assert r.wait == 10 - 3 and r.ride_api == (1080 - 600) / 60, r
    fake.loc[0, "arrmsg1"] = "회차대기"  # 쉬는 상태면 탈 버스 없음
    assert bus_times(fake, c, ASSUME["busCatchMin"], True).iloc[0].status == "쉬는 상태"
    assert np.isfinite(bus_times(fake, c, 0, False).iloc[0].wait)  # 배포본은 회차대기를 거르지 않는다


# ---------------------------------------------------------------- 실행
def compact(df):
    """민감도 비교용: 시간대별 비율만"""
    s = summarize_pair(df)
    return {b: {k: s[b][k] for k in ("n_compared", "bike_faster_pct", "similar_pct", "bus_faster_pct")} for b in s}


def main():
    ap = argparse.ArgumentParser(description="따릉이 vs 버스 수집 데이터 분석")
    ap.add_argument("--until", default="2026-12-21 10:00", help="이 시각 전까지의 수집만 쓴다 (한국 시각)")
    ap.add_argument("--out", default="results", help="결과 폴더")
    args = ap.parse_args()
    t0 = time.time()
    until = pd.Timestamp(args.until)
    os.makedirs(args.out, exist_ok=True)
    self_check()
    setup_fonts()

    arr, bike, stops = load(until)
    bike["station_id"] = bike.station_id.astype(str)
    stations = bike.groupby("station_id").agg(lat=("lat", "median"), lon=("lon", "median"), nm=("name", "last"))
    stations = stations[stations.lat.between(37.41, 37.72) & stations.lon.between(126.76, 127.19)]  # 서울 안 (웹 parseSpot과 같은 범위)

    pairs = [compare_pair(arr, bike, stops, stations, p) for p in PAIRS]
    zero, stock = bike_stock(bike)
    wait, _ = bus_wait(arr, [(i["route"], i["board"]["seq"], i["board"]["stop"]) for i, _ in pairs])

    res = dict(
        until=str(until), generated_at=pd.Timestamp.now().strftime("%Y-%m-%d %H:%M"),
        data=dict(bus_arrivals=dict(rows=int(len(arr)), first=str(arr.t.min()), last=str(arr.t.max()), snapshots_by_route=arr.groupby("route_nm").t.nunique().to_dict()),
                  bike_status=dict(rows=int(len(bike)), first=str(bike.t.min()), last=str(bike.t.max()), snapshots=int(bike.t.nunique()), stations=int(bike.station_id.nunique()))),
        assume=ASSUME,
        pairs=[dict(info, by_band=summarize_pair(o["분석"]), web_rules=dict(working=compact(o["웹작업본"]), deployed=compact(o["웹배포본"])))
               for info, o in pairs],
        bike_stock=stock, bus_wait=wait,
    )

    # 그래프 1: 빠른 쪽이 가장 자주 바뀐 구간에서, 바뀐 횟수가 가장 많은 2시간 반 (세 시간대 중 한 곳 안, 시작은 정각·30분)
    def busiest(df):
        both = df.dropna(subset=["bus", "bike"])
        best_ = (0, both.index.min().floor("30min"))
        for s0 in pd.date_range(both.index.min().ceil("30min"), both.index.max() - pd.Timedelta("150min"), freq="30min"):
            w = both[(both.index >= s0) & (both.index < s0 + pd.Timedelta("150min"))]
            if len(w) and w.band.nunique() == 1 and w.band.iloc[0] in BANDS and changes(w.who) > best_[0]:
                best_ = (changes(w.who), s0)
        return best_
    best = max(pairs, key=lambda p: busiest(p[1]["분석"])[0])
    n_chg, start = busiest(best[1]["분석"])
    fig_timeline(best[1]["분석"], best[0], start, start + pd.Timedelta("150min"), f"{args.out}/fig1_timeline.png")
    fig_share([(i, o["분석"]) for i, o in pairs], f"{args.out}/fig2_share.png")
    res["bike_stock"]["commute_vs_sunday"] = fig_zero(zero, stock["stations"], f"{args.out}/fig3_empty_stations.png")
    res["figures"] = dict(fig1=dict(file="fig1_timeline.png", pair=best[0]["name"], start=str(start), winner_changes=n_chg),
                          fig2=dict(file="fig2_share.png", what="구간 × 시간대별 빠른 쪽 비율"),
                          fig3=dict(file="fig3_empty_stations.png", what="서울 전체 빈 대여소 비율, 일요일 vs 월요일"))
    res["runtime_sec"] = round(time.time() - t0, 1)
    with open(f"{args.out}/results.json", "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1, default=str)
    print(f"완료: {args.out} ({res['runtime_sec']}초)")


if __name__ == "__main__":
    main()
