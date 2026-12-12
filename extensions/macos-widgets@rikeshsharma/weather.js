// SPDX-License-Identifier: GPL-2.0-or-later
// Weather.
//   small  : place, temperature, condition, today's high and low
//   medium : the same in one row, and the next 6 hours
//   large  : medium, plus the next 5 days (low–high bars)
//
// The place comes from Geoclue (Location Services), asked for as org.gnome.Shell
// like GNOME's own weather does; the last fix is remembered so the widget fills
// in straight away after login. Forecasts come through libgweather (MET Norway).
import Clutter from 'gi://Clutter';
import Geoclue from 'gi://Geoclue';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import St from 'gi://St';

import {Widget, Bar, label, loadJSON, saveJSON, TEAL} from './util.js';

Gio._promisify(Geoclue.Simple, 'new');

const REFRESH_S = 20 * 60;
const STATE = 'weather.json';

// condition text from the icon libgweather picks (MET Norway only gives a symbol)
const ICON_TEXT = [
    [/storm/, 'Thunderstorms', 'Thunderstorms'],
    [/snow/, 'Snow', 'Snow'],
    [/showers-scattered/, 'Showers', 'Showers'],
    [/showers|rain/, 'Rain', 'Rain'],
    [/fog|mist/, 'Fog', 'Fog'],
    [/windy/, 'Windy', 'Windy'],
    [/overcast/, 'Cloudy', 'Cloudy'],
    [/few-clouds/, 'Partly Cloudy', 'Partly Cloudy'],
    [/clear/, 'Sunny', 'Clear'],
];

// libgweather's own default follows the locale (en_US → °F); default to °C instead
const UNITS = {
    centigrade: GWeather.TemperatureUnit.CENTIGRADE,
    fahrenheit: GWeather.TemperatureUnit.FAHRENHEIT,
    kelvin: GWeather.TemperatureUnit.KELVIN,
};

const SKY = {
    [GWeather.Sky.CLEAR]: ['Sunny', 'Clear'],
    [GWeather.Sky.FEW]: ['Mostly Sunny', 'Mostly Clear'],
    [GWeather.Sky.SCATTERED]: ['Partly Cloudy', 'Partly Cloudy'],
    [GWeather.Sky.BROKEN]: ['Mostly Cloudy', 'Mostly Cloudy'],
    [GWeather.Sky.OVERCAST]: ['Cloudy', 'Cloudy'],
};

export class WeatherWidget extends Widget {
    constructor() {
        super('weather', 'small');
        this._msg = 'Locating…';

        this._state = loadJSON(STATE, {});
        this._info = new GWeather.Info({
            application_id: 'org.gnome.Shell',
            contact_info: 'https://gitlab.gnome.org/GNOME/gnome-shell/-/raw/HEAD/gnome-shell.doap',
            enabled_providers: GWeather.Provider.MET_NO,
        });
        this._infoId = this._info.connect_after('updated', () => this._render());

        this._locSettings = new Gio.Settings({schema_id: 'org.gnome.system.location'});
        this._locId = this._locSettings.connect('changed::enabled', () => this._start());

        this._cancel = new Gio.Cancellable();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, REFRESH_S, () => {
            if (this._info.location)
                this._info.update();
            return GLib.SOURCE_CONTINUE;
        });

        this.rebuild();
        if (this._state.lat !== undefined)
            this._setPlace(this._state.lat, this._state.lon);
        this._start();
    }

    build() {
        const c = this.content;
        c.add_style_class_name(`macos-wx-${this.size}`);
        this._place = label('', 'macos-wx-place');
        this._place.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
        const top = this.box('macos-wx-top', {}, false);
        top.add_child(this._place);
        top.add_child(new St.Icon({icon_name: 'location-services-active-symbolic', style_class: 'macos-wx-arrow'}));
        this._temp = label('', 'macos-wx-temp');
        this._icon = new St.Icon({style_class: 'macos-wx-icon', x_align: Clutter.ActorAlign.START});
        this._cond = label('', 'macos-wx-cond');
        this._range = label('', 'macos-wx-range');
        this._hourly = this._daily = null;

        if (this.size === 'small') {
            c.add_child(top);
            c.add_child(this._temp);
            c.add_child(new St.Widget({y_expand: true}));
            c.add_child(this._icon);
            c.add_child(this._cond);
            c.add_child(this._range);
            return;
        }
        // medium / large: now in one row, then the hours
        const row = this.box('macos-wx-now', {}, false);
        const left = this.box(null, {x_expand: true});
        left.add_child(top);
        left.add_child(this._temp);
        const right = this.box('macos-wx-now-right', {y_align: Clutter.ActorAlign.START});
        this._icon.x_align = Clutter.ActorAlign.END;
        this._cond.x_align = this._range.x_align = Clutter.ActorAlign.END;
        right.add_child(this._icon);
        right.add_child(this._cond);
        right.add_child(this._range);
        row.add_child(left);
        row.add_child(right);
        c.add_child(row);
        c.add_child(new St.Widget({y_expand: this.size === 'medium'}));
        this._hourly = this.box('macos-wx-hours', {}, false);
        c.add_child(this._hourly);
        if (this.size === 'large') {
            c.add_child(new St.Widget({style_class: 'macos-wx-sep'}));
            this._daily = this.box('macos-wx-days', {y_expand: true});
            c.add_child(this._daily);
        }
    }

    refresh() {
        if (this._msg)
            this._paintMessage();
        else
            this._render();
    }

    activate() {
        if (this._info.location)
            this._info.update();
    }

    async _start() {
        if (!this._locSettings.get_boolean('enabled')) {
            this._stopGeoclue();
            if (this._state.lat === undefined)
                this._message('Turn on Location Services');
            return;
        }
        if (this._gclue || this._starting)
            return;
        this._starting = true;
        try {
            this._gclue = await Geoclue.Simple.new('org.gnome.Shell',
                Geoclue.AccuracyLevel.CITY, this._cancel);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                console.warn(`macos-widgets: location unavailable: ${e.message}`);
                if (this._state.lat === undefined)
                    this._message('Location unavailable');
            }
            return;
        } finally {
            this._starting = false;
        }
        this._gclue.get_client().distance_threshold = 1000;
        this._gclueId = this._gclue.connect('notify::location', () => this._onFix());
        this._onFix();
    }

    _onFix() {
        const loc = this._gclue?.location;
        if (!loc)
            return;
        const {latitude: lat, longitude: lon} = loc;
        if (this._state.lat !== undefined &&
            Math.abs(lat - this._state.lat) < 0.01 && Math.abs(lon - this._state.lon) < 0.01 &&
            this._info.location)
            return;
        this._state = {...this._state, lat, lon};
        saveJSON(STATE, this._state);
        this._setPlace(lat, lon);
    }

    _setPlace(lat, lon) {
        this._info.abort();
        // An empty name makes libgweather name it after the nearest city.
        this._info.set_location(GWeather.Location.new_detached('', null, lat, lon));
        this._info.update();
    }

    _stopGeoclue() {
        if (this._gclueId)
            this._gclue.disconnect(this._gclueId);
        this._gclueId = 0;
        this._gclue = null;
    }

    _message(text) {
        this._msg = text;
        this._paintMessage();
    }

    _paintMessage() {
        this._place.text = '';
        this._temp.text = '';
        this._icon.icon_name = null;
        this._icon.hide();
        this._cond.text = this._msg;
        this._range.text = '';
        this._hourly?.destroy_all_children();
        this._daily?.destroy_all_children();
    }

    _render() {
        const info = this._info;
        if (!info.is_valid()) {
            if (!this._temp.text)
                this._message('Weather unavailable');
            return;
        }
        this._msg = null;
        let unit = GWeather.TemperatureUnit.CENTIGRADE;
        try {
            const pref = new Gio.Settings({schema_id: 'org.gnome.GWeather4'}).get_string('temperature-unit');
            unit = UNITS[pref] ?? unit;
        } catch (e) {
            // schema missing: keep Celsius
        }
        const deg = v => `${Math.round(v)}°`;

        this._place.text = info.get_location_name() || info.get_location()?.get_city_name() || '';
        const [ok, temp] = info.get_value_temp(unit);
        this._temp.text = ok ? deg(temp) : '--';

        this._icon.icon_name = info.get_symbolic_icon_name();
        this._icon.show();
        this._cond.text = this._condition(info);

        // today's high and low: what was seen earlier today, now, and the forecast for
        // the rest of the day (the forecast only covers the hours still to come)
        const today = GLib.DateTime.new_now_local().format('%F');
        const seen = this._state.day === today && this._state.unit === unit;
        let hi = seen ? this._state.hi : -Infinity, lo = seen ? this._state.lo : Infinity;
        if (ok) {
            hi = Math.max(hi, temp);
            lo = Math.min(lo, temp);
            if (!seen || hi !== this._state.hi || lo !== this._state.lo) {
                this._state = {...this._state, day: today, unit, hi, lo};
                saveJSON(STATE, this._state);
            }
        }
        for (const f of info.get_forecast_list()) {
            const [hasTime, time] = f.get_value_update();
            const [hasTemp, t] = f.get_value_temp(unit);
            if (!hasTime || !hasTemp)
                continue;
            if (GLib.DateTime.new_from_unix_local(time).format('%F') !== today)
                continue;
            hi = Math.max(hi, t);
            lo = Math.min(lo, t);
        }
        this._range.text = Number.isFinite(hi) ? `H:${deg(hi)} L:${deg(lo)}` : '';

        if (this._hourly)
            this._renderHours(info, unit, deg);
        if (this._daily)
            this._renderDays(info, unit, deg);
    }

    // forecast entries as {time: GLib.DateTime, temp, icon}
    _forecast(info, unit) {
        const out = [];
        for (const f of info.get_forecast_list()) {
            const [hasTime, time] = f.get_value_update();
            const [hasTemp, temp] = f.get_value_temp(unit);
            if (hasTime && hasTemp)
                out.push({time: GLib.DateTime.new_from_unix_local(time), temp, icon: f.get_symbolic_icon_name()});
        }
        return out;
    }

    _renderHours(info, unit, deg) {
        this._hourly.destroy_all_children();
        const now = GLib.DateTime.new_now_local().to_unix();
        const hours = this._forecast(info, unit).filter(f => f.time.to_unix() > now - 1800).slice(0, 6);
        for (const f of hours) {
            const col = this.box('macos-wx-hour', {x_expand: true});
            const h = f.time.get_hour();
            const text = h === 0 ? '12AM' : h < 12 ? `${h}AM` : h === 12 ? '12PM' : `${h - 12}PM`;
            col.add_child(label(text, 'macos-wx-hour-time', {x_align: Clutter.ActorAlign.CENTER}));
            col.add_child(new St.Icon({icon_name: f.icon, style_class: 'macos-wx-hour-icon', x_align: Clutter.ActorAlign.CENTER}));
            col.add_child(label(deg(f.temp), 'macos-wx-hour-temp', {x_align: Clutter.ActorAlign.CENTER}));
            this._hourly.add_child(col);
        }
    }

    _renderDays(info, unit, deg) {
        this._daily.destroy_all_children();
        const days = new Map();
        for (const f of this._forecast(info, unit)) {
            const key = f.time.format('%F');
            const d = days.get(key) ?? {time: f.time, lo: Infinity, hi: -Infinity, icon: null, noon: 99};
            d.lo = Math.min(d.lo, f.temp);
            d.hi = Math.max(d.hi, f.temp);
            const fromNoon = Math.abs(f.time.get_hour() - 13);   // the afternoon sky stands for the day
            if (fromNoon < d.noon) {
                d.noon = fromNoon;
                d.icon = f.icon;
            }
            days.set(key, d);
        }
        const list = [...days.values()].slice(0, 5);
        if (!list.length)
            return;
        const min = Math.min(...list.map(d => d.lo)), max = Math.max(...list.map(d => d.hi));
        const today = GLib.DateTime.new_now_local().format('%F');
        for (const d of list) {
            const row = this.box('macos-wx-day', {y_expand: true}, false);
            row.add_child(label(d.time.format('%F') === today ? 'Today' : d.time.format('%a'), 'macos-wx-day-name',
                {y_align: Clutter.ActorAlign.CENTER}));
            row.add_child(new St.Icon({icon_name: d.icon, style_class: 'macos-wx-day-icon', y_align: Clutter.ActorAlign.CENTER}));
            row.add_child(label(deg(d.lo), 'macos-wx-day-lo', {y_align: Clutter.ActorAlign.CENTER}));
            // the bar spans the 5-day range; the filled part is this day's low–high
            const bar = new Bar(4);
            const span = Math.max(1, max - min);
            bar.actor.y_align = Clutter.ActorAlign.CENTER;
            bar.setRange((d.lo - min) / span, (d.hi - min) / span, TEAL);
            row.add_child(bar.actor);
            row.add_child(label(deg(d.hi), 'macos-wx-day-hi', {y_align: Clutter.ActorAlign.CENTER}));
            this._daily.add_child(row);
        }
    }

    _condition(info) {
        const [hasCond, phenomenon] = info.get_value_conditions();
        if (hasCond && phenomenon !== GWeather.ConditionPhenomenon.NONE &&
            phenomenon !== GWeather.ConditionPhenomenon.INVALID) {
            const s = info.get_conditions();
            if (s && s !== '-')
                return s.charAt(0).toUpperCase() + s.slice(1);
        }
        const icon = info.get_symbolic_icon_name() ?? '';
        const day = !icon.includes('night');
        for (const [re, dayText, nightText] of ICON_TEXT) {
            if (re.test(icon))
                return day ? dayText : nightText;
        }
        const [hasSky, sky] = info.get_value_sky();
        const names = hasSky ? SKY[sky] : null;
        if (names)
            return names[info.is_daytime() ? 0 : 1];
        const sky2 = info.get_sky();
        return sky2 && sky2 !== 'Unknown' ? sky2 : '';
    }

    destroy() {
        this._cancel.cancel();
        this._stopGeoclue();
        GLib.source_remove(this._timer);
        this._locSettings.disconnect(this._locId);
        this._info.disconnect(this._infoId);
        this._info.abort();
        super.destroy();
    }
}
