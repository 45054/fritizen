# Fritizen – welche Taste was macht

Für die Samsung Smart Remote des Frame-Fernsehers (2023).

Die Tabellen weiter unten erzeugt ein kleines Programm aus derselben Tastentabelle, nach der
Fritizen die Tasten auswertet und seine Tastenhilfe zeigt (`node tools/tasten-doc.js --write`);
ein Test meldet, wenn Dokument und App auseinanderlaufen.

## Die Fernbedienung in Kürze

- **Grundtasten:** das Steuerkreuz ▲ ▼ ◄ ► mit **OK** in der Mitte und **Zurück**. Mit diesen
  sechs Tasten geht in Fritizen alles.
- **CH-Wippe:** nach oben oder unten schaltet um (in Listen: seitenweise blättern); **in der
  Mitte drücken** öffnet die Programmübersicht und schließt sie wieder.
- **Taste 123:** Der Fernseher blendet ein Tastenfeld ein mit den Ziffern 0–9, den vier
  Farbtasten (Rot, Grün, Gelb, Blau) und INFO. Dort einen Eintrag auswählen; Fritizen bekommt
  ihn wie eine echte Taste. Das sind Abkürzungen, nötig ist keine davon. Halten lassen sich
  diese Einträge nicht (der Fernseher schickt jede Taste nur kurz); „INFO lange“ geht deshalb
  nur mit einer Fernbedienung, die eine eigene INFO-Taste hat.
- **Bleiben beim Fernseher**, Fritizen bekommt sie nicht: die Lautstärke-Wippe, Home, das
  Mikrofon, Ein/Aus und die vier App-Tasten (Netflix, Disney+ und andere). Play/Pause ist in
  Fritizen nicht belegt (Fernsehen lässt sich nicht anhalten).
- **Zurück lange halten** beendet Fritizen sofort, ohne Rückfrage. Das macht der Fernseher
  selbst, Fritizen kann es nicht abfangen. Die Wiedergabe endet dabei wie beim Wechsel in eine
  andere App. Zum Beenden mit Rückfrage: Zurück, ▲, OK (Menü › Beenden), dann ► und OK.

## So kommt man überall hin

- Im Fernsehbild öffnet **Zurück** das **Menü**. Darin steht jede Funktion: Programmübersicht,
  Senderliste, Sender nach Nummer und Programmdaten laden; dann Favoriten (die Liste) und
  Favoriten bearbeiten; dann Teletext/Untertitel/Ton (das Sendermenü), Einstellungen,
  Technische Infos, Tastenhilfe und Beenden. Ein Stern oben im Menü zeigt, ob der laufende
  Sender ein Favorit ist. Läuft gerade eine Nummerneingabe oder das Durchblättern der
  Infobar, bricht das erste Zurück sie ab; das nächste öffnet das Menü.
- **Programmdaten laden** (im Menü) liest die Programmdaten aller Sender auf einmal. Die
  FRITZ!Box liefert einem Gerät nur einen Sender gleichzeitig, deshalb pausiert das Bild so
  lange (etwa 11 Sekunden je Frequenz, bei rund 20 Frequenzen drei bis vier Minuten).
  **Zurück** bricht ab, ein Senderwechsel ebenso; was schon gelesen ist, bleibt. Ohne das
  Laden kommen die Programmdaten mit jedem Sender, den man ansieht, und bleiben über das
  Ausschalten hinaus erhalten.
- In jeder Einblendung schließt **Zurück** sie wieder.
- **OK** im Fernsehbild öffnet die Senderliste, **►** die Infobar, ein zweites **►** das
  Sendermenü. **◄** springt zum vorigen Sender.
- Das **Sendermenü** gehört zum laufenden Sender und zeigt unter sich die Beschreibung der
  Sendung. Es hat nur die Zeilen, mit denen der Sender etwas anfangen kann: **Teletext** (OK
  öffnet ihn), **Untertitel**, **Audiospur** (wenn es mehr als eine gibt), **Bildformat** und
  **Favorit**. **▲ ▼** wählen die Zeile, **◄ ►** ändern den Wert, **OK** oder **Zurück**
  schließen. Das zweite ► geht auch gleich nach dem Umschalten, solange die Infobar noch
  steht.
- Der **Teletext** beginnt mit Seite 100; Bild und Ton laufen dahinter weiter. Die Seitennummern
  auf der Seite sind anwählbar: **▲ ▼ ◄ ►** setzen die Markierung, **OK** zeigt die Seite,
  **Zurück** schließt den Teletext. Unter der
  Seite stehen die vorige und die nächste Seite, bei mehrteiligen Seiten die Unterseite (OK
  hält eine fest), „Index“ (Seite 100) und „Seite“ zum Eingeben einer Nummer. Manche Sender (Das
  Erste, ZDF, arte) schicken ein Verzeichnis ihrer Seiten mit: Dort stehen außen auch das
  vorige und das nächste **Thema** mit seinem Namen, und statt „Index“ gibt es die
  **Übersicht**. Sie zeigt links die Bereiche und rechts die Themen des markierten Bereichs:
  **▲ ▼** wählen, **►** geht zu den Themen, **OK** zeigt die Seite, **Zurück** führt zur Seite
  davor; zweimal OK auf „Übersicht“ zeigt Seite 100. Die Seiten kommen der Reihe nach vom
  Sender; auf manche wartet man deshalb eine Weile. Den Sender wechselt man wieder im
  Fernsehbild: Die CH-Wippe blättert im Teletext durch die Seiten.
- In der **Programmübersicht** wählen **▲ ▼** den Sender, **◄** wechselt die Liste (Alle
  Sender, Favoriten, Radio, wie in der Senderliste; eine Liste ohne Sender wird übersprungen)
  und **►** geht zu den Sendungen des Senders. Dort wählen **▲ ▼** die Sendung, **◄** oder
  **Zurück** führen zu den Sendern zurück. **OK** schaltet in beiden Fällen auf den Sender um.
- **Favoriten bearbeiten** (im Menü) zeigt alle Sender in einer Liste: **OK** setzt oder
  entfernt den Stern, **Zurück** schließt. Solange es noch keinen Favoriten gibt, öffnet **OK**
  in der leeren Favoritenliste dieselbe Liste.
- Die **Tastenhilfe** in der App (Menü › Tastenhilfe) zeigt dieselben Tabellen wie dieses
  Dokument, ohne die Tasten anderer Fernbedienungen.

### Weit springen ohne Zifferntasten

- In der Senderliste und der Programmübersicht: **▲ ▼ gedrückt halten** lässt die Markierung
  durchlaufen; vom ersten Sender führt ▲ direkt zum letzten. Die **CH-Wippe** blättert
  seitenweise (je 11 Sender).
- **Sender nach Nummer** (im Menü): drei Ziffern, die Nummer des laufenden Senders steht schon
  da. **▲ ▼** ändern die markierte Ziffer, **◄ ►** wechseln die Stelle, **OK** schaltet um.
  Beispiel von Sender 1 zu Sender 82: Zurück, 2× ▼, OK (Anzeige 0 0 1), ►, 2× ▼ (0 → 9 → 8),
  ►, ▲ (1 → 2), OK.
- Mit der Taste 123 geht es direkt: Ziffern wählen, dann OK oder kurz warten.

## Tasten je Bildschirm

<!-- BEGIN generated: keys -->
### Fernsehbild

| Taste | Funktion |
|---|---|
| ▲ ▼ | Sender wechseln (mit der Einstellung „Pfeiltasten ▲▼: Durchblättern“: nur ansehen, OK schaltet um) |
| ◄ | Voriger Sender |
| ► | Infobar; noch einmal: Sendermenü mit der Beschreibung der Sendung (beim Durchblättern nur die Beschreibung) |
| OK | Senderliste (beim Durchblättern: umschalten) |
| Zurück | Menü mit allen Funktionen (bricht eine Nummerneingabe, das Durchblättern oder das Laden der Programmdaten ab) |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Sender wechseln |
| CH drücken | Fernbedienung | Programmübersicht |
| Zurück lange | Fernbedienung | Beendet Fritizen sofort, ohne Rückfrage (das macht der Fernseher) |
| 0–9 | Taste 123 | Sender nach Nummer; OK oder kurz warten |
| INFO | Taste 123 | Wie ► |
| Rot | Taste 123 | Favoritenliste |
| Grün | Taste 123 | Sendermenü: Audiospur |
| Gelb | Taste 123 | Sendermenü: Untertitel |
| Blau | Taste 123 | Einstellungen |

### Menü

| Taste | Funktion |
|---|---|
| ▲ ▼ | Eintrag wählen (oben geht es unten weiter) |
| OK | Eintrag öffnen; bei Technische Infos: umschalten; bei „Programmdaten laden“: das Laden beginnt |
| ◄ ► | Technische Infos umschalten |
| Zurück | Menü schließen |

### Senderliste

| Taste | Funktion |
|---|---|
| ▲ ▼ | Sender wählen (gedrückt halten: schnell; vom ersten Sender geht es zum letzten) |
| ◄ ► | Liste wechseln: Alle Sender, Favoriten, Radio |
| OK | Umschalten und Liste schließen (in der leeren Favoritenliste: Favoriten bearbeiten) |
| Zurück | Liste schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Seitenweise blättern (11 Sender) |
| CH drücken | Fernbedienung | Programmübersicht |
| 0–9 | Taste 123 | Zum Sender mit dieser Nummer springen |
| Rot | Taste 123 | Favorit an oder aus für den markierten Sender |
| Blau | Taste 123 | Einstellungen |

### Favoriten bearbeiten

| Taste | Funktion |
|---|---|
| ▲ ▼ | Sender wählen (gedrückt halten: schnell; vom ersten Sender geht es zum letzten) |
| OK | Stern setzen oder entfernen |
| Zurück | Fertig: schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Seitenweise blättern (11 Sender) |
| 0–9 | Taste 123 | Zum Sender mit dieser Nummer springen |
| Rot | Taste 123 | Wie OK |

### Programmübersicht

| Taste | Funktion |
|---|---|
| ▲ ▼ | Sender wählen (gedrückt halten: schnell) |
| ◄ | Liste wechseln: Alle Sender, Favoriten, Radio |
| ► | Zu den Sendungen des Senders |
| OK | Auf den Sender umschalten |
| Zurück | Programmübersicht schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Seitenweise blättern (11 Sender) |
| CH drücken | Fernbedienung | Programmübersicht schließen |
| Blau | Taste 123 | Einstellungen |

### Programmübersicht: Sendungen

| Taste | Funktion |
|---|---|
| ▲ ▼ | Sendung wählen |
| ◄ / Zurück | Zurück zu den Sendern |
| OK | Auf den Sender umschalten |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH drücken | Fernbedienung | Programmübersicht schließen |

### Sender nach Nummer

| Taste | Funktion |
|---|---|
| ▲ ▼ | Ziffer ändern |
| ◄ ► | Stelle wechseln |
| OK | Auf den Sender mit dieser Nummer umschalten |
| Zurück | Abbrechen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| 0–9 | Taste 123 | Ziffer eingeben |

### Sendermenü

| Taste | Funktion |
|---|---|
| ▲ ▼ | Zeile wählen |
| ◄ ► | Wert ändern: Untertitel, Audiospur, Bildformat, Favorit |
| OK | Teletext oder „Mitlesen“ öffnen; Favorit an oder aus; in den anderen Zeilen: schließen |
| Zurück | Schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Schließen und Sender wechseln |
| CH drücken | Fernbedienung | Programmübersicht |
| 0–9 | Taste 123 | Schließen und Sender nach Nummer |
| INFO | Taste 123 | Schließen |
| Rot | Taste 123 | Favoritenliste |
| Grün | Taste 123 | Zur Zeile Audiospur |
| Gelb | Taste 123 | Zur Zeile Untertitel |
| Blau | Taste 123 | Einstellungen |

### Mitlesen

| Taste | Funktion |
|---|---|
| ▲ ▼ | Zurücklesen, wieder vor (nach 15 Sekunden ohne Taste läuft der Text wieder mit) |
| ◄ ► | Schrift kleiner, größer (solange die Infobar zu sehen ist: ► öffnet das Sendermenü) |
| OK | Vorschau auf den nächsten Untertitel an oder aus; beim Zurücklesen: zu jetzt |
| Zurück | „Mitlesen“ schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Sender wechseln, „Mitlesen“ bleibt offen |
| CH drücken | Fernbedienung | Programmübersicht |
| 0–9 | Taste 123 | Sender nach Nummer |
| INFO | Taste 123 | Infobar; noch einmal: Sendermenü |

### Teletext

| Taste | Funktion |
|---|---|
| ▲ ▼ ◄ ► | Seitennummer auf der Seite wählen; darunter: vorige Seite, nächste Seite, Unterseite, Index, Seite eingeben; je nach Sender auch voriges und nächstes Thema und Übersicht statt Index |
| OK | Zeigen, was markiert ist; „Index“: Inhaltsseite des Teletextes; „Übersicht“: Liste seiner Bereiche und Themen; „Seite“: Nummer eingeben; nach einem Fehler: neu versuchen |
| Zurück | Teletext schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| CH ▲ ▼ | Fernbedienung | Nächste und vorige Seite |
| 0–9 | Taste 123 | Seitennummer eingeben (drei Ziffern) |
| Rot / Grün / Gelb / Blau | Taste 123 | Die Seite zum farbigen Wort in der untersten Zeile |

### Teletext: Übersicht

| Taste | Funktion |
|---|---|
| ▲ ▼ | Bereich oder Thema wählen |
| ► | Zu den Themen des Bereichs |
| ◄ | Zurück zu den Bereichen |
| OK | Die Seite des Bereichs oder Themas zeigen |
| Zurück | Zurück zur Seite |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| 0–9 | Taste 123 | Seitennummer eingeben (drei Ziffern) |

### Teletext: Seite eingeben

| Taste | Funktion |
|---|---|
| ▲ ▼ | Ziffer ändern |
| ◄ ► | Stelle wechseln |
| OK | Diese Seite zeigen |
| Zurück | Abbrechen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| 0–9 | Taste 123 | Ziffer eingeben; nach der dritten erscheint die Seite |

### Einstellungen

| Taste | Funktion |
|---|---|
| ▲ ▼ | Zeile wählen |
| ◄ ► / OK | Wert ändern; bei der FRITZ!Box-Adresse: Eingabe öffnen; bei „Zurücksetzen“: Frage öffnen; bei „Über Fritizen“: Seite öffnen |
| Zurück | Schließen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| Blau | Taste 123 | Schließen |

### FRITZ!Box-Adresse

| Taste | Funktion |
|---|---|
| ▲ ▼ | Ziffer ändern |
| ◄ ► | Stelle wechseln |
| OK | Adresse übernehmen; die Senderliste wird neu geladen |
| Zurück | Abbrechen, zurück zu den Einstellungen |

Abkürzungen:

| Taste | wo | Funktion |
|---|---|---|
| 0–9 | Taste 123 | Ziffer eingeben |

### Meldung

| Taste | Funktion |
|---|---|
| ◄ ► | Knopf wählen: Neu versuchen, Einstellungen, App beenden (hat die Meldung keine Auswahl: wie im Fernsehbild) |
| OK | Gewählten Knopf ausführen (ohne Knopf: Meldung schließen) |
| Zurück | Meldung schließen, es folgt kein neuer Versuch; alle anderen Tasten wirken wie im Fernsehbild |

### Frage „Fritizen beenden?“

| Taste | Funktion |
|---|---|
| ◄ ► | Abbrechen oder Beenden wählen |
| OK | Auswahl bestätigen |
| Zurück | Abbrechen |

### Frage „Fritizen zurücksetzen?“

| Taste | Funktion |
|---|---|
| ◄ ► | Abbrechen oder Zurücksetzen wählen |
| OK | Auswahl bestätigen |
| Zurück | Abbrechen, zurück zu den Einstellungen |

### Über Fritizen

| Taste | Funktion |
|---|---|
| OK / Zurück | Zurück zu den Einstellungen |

### Tastenhilfe

| Taste | Funktion |
|---|---|
| ◄ ► ▲ ▼ | Seite wechseln |
| OK / Zurück | Tastenhilfe schließen |
<!-- END generated: keys -->

## Tasten anderer Samsung-Fernbedienungen

Nicht auf der Smart Remote, aber auf anderen Fernbedienungen; Fritizen versteht sie zusätzlich.
EXIT fragt erst, ob Fritizen beendet werden soll (falls der Fernseher die Taste an Fritizen
weitergibt).

<!-- BEGIN generated: other -->
| Taste | wo in Fritizen | Funktion |
|---|---|---|
| INFO lange | Fernsehbild | Technische Infos an oder aus |
| CH LIST | Fernsehbild | Senderliste |
| PRE-CH | Fernsehbild | Voriger Sender |
| TTX | Fernsehbild | Technische Infos an oder aus |
| CH LIST | Senderliste | Liste schließen |
| EXIT | Überall | Frage „Fritizen beenden?“ |
<!-- END generated: other -->
