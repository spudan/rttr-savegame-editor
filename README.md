# RttR Savegame-Editor

Ein Lager-Editor für Spielstände von [Return to the Roots](https://www.siedler25.org/), dem Open-Source-Nachbau von „Die Siedler II“. Er zeigt den Bestand aller Hauptquartiere und Lagerhäuser an und lässt dich Waren und Personen ändern, zum Beispiel wenn dir in einer Partie Holz oder Bretter ausgegangen sind. Außerdem schaltet er Münz- und Rüstungszufuhr für alle Militärgebäude auf einmal um und kann sie auffüllen.

*English: A warehouse editor for Return to the Roots savegames. It runs entirely in your browser, shows the stock of every headquarters and storehouse, and lets you change wares and people. It can also switch coin and armor delivery for all military buildings at once and fill them up. The UI is in German.*

**Direkt im Browser öffnen:** https://spudan.github.io/rttr-savegame-editor/

## Funktionen

- Zeigt alle Hauptquartiere und Lagerhäuser aller Spieler mit Position und Bestand
- Ändert jede Ware (Holz, Bretter, Werkzeuge, Nahrung …) und jede Person (Träger, Berufe, Soldaten aller Ränge)
- Schnellknöpfe, z. B. „+100 Holz, Bretter, Steine“
- Militärgebäude: Münz- und Rüstungszufuhr für alle Gebäude eines Spielers an- oder abschalten, alle (oder einzelne) mit Münzen und Rüstungen auffüllen; die Beförderung startet nach dem Laden von selbst
- Passt den Gesamtbestand des Spielers automatisch mit an, damit Statistik und Lager zusammenpassen
- Speichert immer eine **neue** Datei mit „bearbeitet“ im Namen, das Original bleibt unverändert
- In Chrome und Edge: SAVE-Ordner einmal verbinden, dann listet der Editor alle Spielstände auf und speichert direkt dorthin
- Läuft komplett lokal im Browser. Es werden keine Daten hochgeladen.

## Benutzung

1. Die [Webseite](https://spudan.github.io/rttr-savegame-editor/) öffnen oder `index.html` herunterladen und im Browser öffnen.
2. Einen Spielstand (`.sav`) hineinziehen oder in Chrome/Edge den SAVE-Ordner verbinden.
3. Spieler und Lager wählen, Werte ändern, „Speichern“.
4. Den Spielstand im Spiel laden.

Spielstände liegen hier:

| System  | Ordner |
|---------|--------|
| Windows | `%USERPROFILE%\Saved Games\Return To The Roots\SAVE` (im Explorer: „Gespeicherte Spiele“) |
| Linux   | `~/.s25rttr/SAVE` |
| macOS   | `~/Library/Application Support/Return To The Roots/SAVE` |

**Mach vorher eine Kopie deines Spielstands.** Sehr unrealistische Werte, etwa 0 Träger im Hauptquartier, können das Spiel durcheinanderbringen.

## Grenzen

- Unterstützt Spielstände aktueller Versionen (getestet mit Spieldaten-Version 15). Ältere Spielstände werden vermutlich nicht erkannt.
- Häfen werden noch nicht erkannt.
- Rüstungen gibt es nur, wenn in der Partie die Lederwirtschaft an ist.
- Auffüllen legt Münzen und Rüstungen direkt ins Gebäude, sie werden nicht aus dem Lager genommen.
- Die gespeicherte Datei ist ungepackt (mehrere MB statt einiger hundert KB). Return to the Roots lädt sie normal und packt sie beim nächsten Speichern im Spiel wieder.

## Fehler melden

Funktioniert etwas nicht? Bitte melde es als [Issue](https://github.com/spudan/rttr-savegame-editor/issues). Hilfreich sind:

- deine Version von Return to the Roots und dein Browser
- was du gemacht hast und was passiert ist (Fehlermeldung, falsche Werte, Spiel lädt nicht …)
- wenn möglich der betroffene Spielstand als Anhang

Achtung: Ein Spielstand enthält die Spielernamen. Issues sind öffentlich. Wenn im Spielstand dein echter Name steht, überleg dir vorher, ob du die Datei anhängen willst.

Auch Verbesserungsvorschläge und Pull Requests sind willkommen.

## Wie es funktioniert

Ein Spielstand besteht aus einem kleinen Header (Karte, Spieler, Einstellungen) und dem eigentlichen Spielzustand als bzip2-gepackter Block. Der Editor entpackt diesen Block mit einem eigenen bzip2-Decoder und sucht darin die Lagergebäude: Jedes serialisierte Objekt beginnt mit Objekt-ID und Typ und endet mit einem Prüfcode (`0xFFFF ^ Typ ^ ID`). Zwischen Gebäudekopf und Prüfcode steht das Inventar als Liste von Zählern (Anzeige- und echter Wert, Einlagerungs-Einstellung) für jede Ware und jeden Beruf. Diese Zähler ändert der Editor, zusätzlich den Gesamtbestand des Spielers, und schreibt den Spielzustand ungepackt zurück, was der Ladecode von Return to the Roots ebenfalls akzeptiert.

Militärgebäude sind schwieriger, weil zwischen ihren Feldern eingebettete Objekte stehen können (Soldaten, Waren, ganze Straßen samt Fahnen). Der Editor liest sie deshalb Feld für Feld nach dem Aufbau in `nobMilitary.cpp`, folgt dabei allen möglichen Lesarten und überspringt eingebettete Objekte notfalls bis zu ihrem Prüfcode. Ein Gebäude wird nur geändert, wenn genau eine Lesart bis zu seinem eigenen Prüfcode passt. Beim Auffüllen bekommt ein Gebäude ohne laufende Beförderung ein neues Beförderungsereignis; das wird auch in die Ereignisliste des Spiels eingetragen (deren Anzahl muss genau der Zahl der Ereignisse im Spielstand entsprechen, sonst bricht der Editor ab). Vor dem Schreiben liest der Editor die neue Datei noch einmal ein und prüft jede Änderung.

Die Struktur stammt aus dem Quellcode von [s25client](https://github.com/Return-To-The-Roots/s25client) (`Savegame.cpp`, `SerializedGameData.cpp`, `nobBaseWarehouse.cpp`, `nobMilitary.cpp`, `EventManager.cpp`).

## Entwicklung

```
src/core.js     Lesen, Ändern und Schreiben der Spielstände (ohne Abhängigkeiten)
src/page.html   Oberfläche
build.py        baut index.html (fügt core.js in die Seite ein)
tools/inspect.js  zeigt alle Lager und Militärgebäude eines Spielstands in der Konsole
```

```
python3 build.py
node tools/inspect.js pfad/zum/spielstand.sav
```

`index.html` ist generiert. Änderungen bitte in `src/` machen und danach `build.py` laufen lassen.

## Hinweis

Dies ist ein inoffizielles Fanprojekt und steht in keiner Verbindung zum Return-to-the-Roots-Team oder zu Ubisoft. „Die Siedler“ ist eine Marke von Ubisoft.

## Lizenz

[GPL-3.0](LICENSE)
