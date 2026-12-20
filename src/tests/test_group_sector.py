import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server
import test_paper

CSV = "ISIN;groups_name;total_share;PRU;Sector;name\nUS0000000001;CTO;10;100$;Semicondutor;Acme\nUS0000000001;PEA;1;100$;Semicondutor;Acme\nFR0000000002;PEA;4;50;;Beta\n"


class RealGroupSectorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        for key, value in {'STATE': root/'state', 'DB_PATH': root/'state/db.sqlite', 'IMPORTS': root/'imports'}.items():
            patcher = patch.object(server, key, value); patcher.start(); self.addCleanup(patcher.stop)
        server.init_state()
        with server.db_connect() as db:
            db.execute("INSERT INTO users(id,name,email,salt,password_hash,created_at) VALUES(2,'u','u@example.com',X'00',X'00',1)")
        server.save_import(2, CSV, 'a.csv')

    def rows(self):
        return [(r['identifier'], r['group'], float(r['shares']), r['sector']) for r in server.parse_csv_text(server.source_for(2).read_text(encoding='utf-8'))[0]]

    def edit(self, **extra):
        server.real_trade(2, {'identifier': 'FR0000000002', 'group': 'PEA', 'side': 'edit', 'shares': 4, 'price': 50, 'currency': 'EUR', **extra})

    def test_edit_moves_position_and_sets_sector(self):
        with self.assertRaises(ValueError):  # the target envelope must exist
            self.edit(newGroup='CTO Fortuneo', sector='Énergie')
        server.real_envelope(2, {'action': 'create', 'name': 'CTO Fortuneo'})
        self.edit(newGroup='CTO Fortuneo', sector='Énergie')
        self.assertIn(('FR0000000002', 'CTO Fortuneo', 4.0, 'Énergie'), self.rows())
        self.assertNotIn('PEA', [r[1] for r in self.rows() if r[0] == 'FR0000000002'])

    def test_edit_without_sector_or_group_changes_nothing_else(self):
        self.edit(shares=5)
        self.assertIn(('FR0000000002', 'PEA', 5.0, ''), self.rows())

    def test_edit_refuses_a_move_onto_an_existing_position(self):
        with self.assertRaises(ValueError):
            server.real_trade(2, {'identifier': 'US0000000001', 'group': 'PEA', 'side': 'edit', 'shares': 1, 'price': 100, 'currency': 'USD', 'fxRate': .9, 'newGroup': 'CTO'})
        self.assertEqual(len(self.rows()), 3)

    def test_buy_needs_an_envelope_and_its_cash_and_keeps_existing_sector(self):
        with self.assertRaises(ValueError):  # no envelope
            server.real_trade(2, {'identifier': 'NEW0000000003', 'side': 'buy', 'shares': 1, 'price': 10, 'currency': 'EUR'})
        with self.assertRaises(ValueError):  # unknown envelope
            server.real_trade(2, {'identifier': 'NEW0000000003', 'group': 'CTO Général', 'side': 'buy', 'shares': 1, 'price': 10, 'currency': 'EUR'})
        with self.assertRaises(ValueError) as error:  # no liquidity in the envelope
            server.real_trade(2, {'identifier': 'NEW0000000003', 'group': 'CTO', 'side': 'buy', 'shares': 1, 'price': 10, 'currency': 'EUR'})
        self.assertIn('versement', str(error.exception))
        server.real_deposit(2, {'group': 'CTO', 'amount': 200})
        server.real_deposit(2, {'group': 'PEA', 'amount': 100})
        server.real_trade(2, {'identifier': 'NEW0000000003', 'group': 'cto', 'side': 'buy', 'shares': 1, 'price': 10, 'currency': 'EUR', 'sector': 'Actions générales'})
        self.assertIn(('NEW0000000003', 'CTO', 1.0, 'Actions générales'), self.rows())
        self.assertIn(('LIQUIDITY_EURO', 'CTO', 190.0, ''), self.rows())
        server.real_trade(2, {'identifier': 'US0000000001', 'group': 'CTO', 'side': 'buy', 'shares': 1, 'price': 100, 'currency': 'USD', 'fxRate': .9, 'sector': 'Autre'})
        self.assertIn(('US0000000001', 'CTO', 11.0, 'Semicondutor'), self.rows())
        server.real_trade(2, {'identifier': 'FR0000000002', 'group': 'PEA', 'side': 'buy', 'shares': 1, 'price': 50, 'currency': 'EUR', 'sector': 'Énergie'})
        self.assertIn(('FR0000000002', 'PEA', 5.0, 'Énergie'), self.rows())  # an empty sector is filled
        self.assertIn(('LIQUIDITY_EURO', 'CTO', 100.0, ''), self.rows())  # 100 $ at 0.9
        self.assertIn(('LIQUIDITY_EURO', 'PEA', 50.0, ''), self.rows())
        with server.db_connect() as db:
            self.assertEqual([(d['group'], d['amount']) for d in server.envelopes.deposits(db, 'real', 2)], [('CTO', 200), ('PEA', 100)])

    def test_envelopes_are_created_renamed_and_deleted(self):
        with server.db_connect() as db:
            self.assertEqual(server.envelopes.names(db, 'real', 2), ['CTO', 'PEA'])  # from the imported CSV
        with self.assertRaises(ValueError):
            server.real_envelope(2, {'action': 'create', 'name': 'pea'})
        server.real_envelope(2, {'action': 'rename', 'name': 'PEA', 'newName': 'PEA Fortuneo'})
        self.assertEqual({r[1] for r in self.rows()}, {'CTO', 'PEA Fortuneo'})
        with self.assertRaises(ValueError):  # not empty
            server.real_envelope(2, {'action': 'delete', 'name': 'PEA Fortuneo'})
        server.real_envelope(2, {'action': 'create', 'name': 'Vide'})
        server.real_envelope(2, {'action': 'delete', 'name': 'Vide'})
        view = server.real_view(2)
        self.assertEqual([e['name'] for e in view['envelopes']], ['CTO', 'PEA Fortuneo'])
        self.assertEqual(view['depositTotal'], 0)

    def test_sector_column_is_created_when_missing(self):
        server.save_import(2, "ISIN;groups_name;total_share;PRU\nFR0000000002;PEA;4;50\n", 'b.csv')
        self.edit(sector='Énergie')
        self.assertIn(('FR0000000002', 'PEA', 4.0, 'Énergie'), self.rows())

    def test_virtual_sector_follows_real_portfolio_until_set(self):
        data = {'account': {}, 'positions': [{'identifier': 'US0000000001', 'name': 'x', 'sector': ''},
                                             {'identifier': 'US0000000001', 'name': 'x', 'sector': 'Mon secteur'},
                                             {'identifier': 'ZZ', 'name': 'Inconnu', 'sector': ''}]}
        with patch.object(server, 'future_dividend', return_value=None):
            result = server.enrich_virtual(data, 2)
        self.assertEqual([p['sector'] for p in result['positions']], ['Semicondutor', 'Mon secteur', 'Actions générales'])


class VirtualGroupSectorTests(unittest.TestCase):
    setUp = test_paper.PaperTests.setUp

    def position(self, group='Virtuel'):
        return next(p for p in self.paper.portfolio(2)['positions'] if p['group'] == group)

    def test_edit_changes_group_and_sector_keeping_history(self):
        self.paper.create(2, 1000)
        self.paper.envelope(2, {'action': 'create', 'name': 'PEA'})
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 2, 'price': 100, 'sector': 'Tech'})
        self.assertEqual(self.position()['sector'], 'Tech')
        self.paper.edit_position(2, {'identifier': 'TEST', 'group': 'Virtuel', 'newGroup': 'PEA', 'sector': 'Énergie', 'shares': 2, 'pru': 100})
        moved = self.position('PEA')
        self.assertEqual((moved['sector'], moved['shares'], moved['pruQuote']), ('Énergie', 2, 100))
        self.assertTrue(all(t['group_name'] == 'PEA' for t in self.paper.portfolio(2)['trades']))

    def test_move_onto_existing_position_is_refused_and_sector_survives_buys(self):
        self.paper.create(2, 1000)
        with self.assertRaises(ValueError):
            self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'CTO'})
        for name in ('CTO', 'PEA'):
            self.paper.envelope(2, {'action': 'create', 'name': name})
        with self.assertRaises(ValueError):  # cash belongs to an envelope: CTO has none yet
            self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'CTO'})
        for name in ('CTO', 'PEA'):
            self.paper.deposit(2, {'group': name, 'amount': 100})
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'CTO', 'sector': 'Tech'})
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'CTO', 'sector': 'Autre'})
        self.assertEqual(self.position('CTO')['sector'], 'Tech')
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'PEA'})
        with self.assertRaises(ValueError):
            self.paper.edit_position(2, {'identifier': 'TEST', 'group': 'PEA', 'newGroup': 'CTO', 'shares': 1, 'pru': 10})
        self.assertEqual({p['group'] for p in self.paper.portfolio(2)['positions']}, {'CTO', 'PEA'})

    def test_virtual_deposits_and_envelopes(self):
        self.paper.create(2, 1000)
        data = self.paper.portfolio(2)
        self.assertEqual((data['depositTotal'], [e['name'] for e in data['envelopes']]), (1000, ['Virtuel']))
        self.paper.deposit(2, {'group': 'Virtuel', 'amount': 500})
        with self.assertRaises(ValueError):
            self.paper.deposit(2, {'group': 'Inconnue', 'amount': 5})
        data = self.paper.portfolio(2)
        self.assertEqual((data['account']['cash'], data['depositTotal']), (1500, 1500))
        self.paper.envelope(2, {'action': 'rename', 'name': 'Virtuel', 'newName': 'Test'})
        self.assertEqual(self.paper.portfolio(2)['envelopes'], [{'name': 'Test', 'cash': 1500, 'cashUsd': 0, 'value': 1500, 'lines': 0, 'deposits': 1500}])
        self.paper.envelope(2, {'action': 'create', 'name': 'PEA'})
        self.paper.deposit(2, {'group': 'PEA', 'amount': 100})
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 60, 'group': 'PEA'})
        envelopes = {e['name']: e for e in self.paper.portfolio(2)['envelopes']}
        self.assertEqual((envelopes['PEA']['cash'], envelopes['Test']['cash']), (40, 1500))
        self.paper.set_cash(2, {'group': 'Test', 'currency': 'EUR', 'amount': 700})
        data = self.paper.portfolio(2)
        self.assertEqual(data['account']['cash'], 740)  # the account total is the sum of the envelopes
        self.assertEqual(sum(e['value'] for e in data['envelopes']), data['value'])  # cash lines belong to envelopes
        with self.assertRaises(ValueError):  # not empty: cash left
            self.paper.envelope(2, {'action': 'delete', 'name': 'Test'})


if __name__ == '__main__':
    unittest.main()
