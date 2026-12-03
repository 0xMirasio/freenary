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

    def test_buy_defaults_to_general_cto_and_keeps_existing_sector(self):
        server.real_trade(2, {'identifier': 'NEW0000000003', 'side': 'buy', 'shares': 1, 'price': 10, 'currency': 'EUR', 'sector': 'Actions générales'})
        self.assertIn(('NEW0000000003', 'CTO Général', 1.0, 'Actions générales'), self.rows())
        server.real_trade(2, {'identifier': 'US0000000001', 'group': 'CTO', 'side': 'buy', 'shares': 1, 'price': 100, 'currency': 'USD', 'fxRate': .9, 'sector': 'Autre'})
        self.assertIn(('US0000000001', 'CTO', 11.0, 'Semicondutor'), self.rows())
        server.real_trade(2, {'identifier': 'FR0000000002', 'group': 'PEA', 'side': 'buy', 'shares': 1, 'price': 50, 'currency': 'EUR', 'sector': 'Énergie'})
        self.assertIn(('FR0000000002', 'PEA', 5.0, 'Énergie'), self.rows())  # an empty sector is filled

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
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 2, 'price': 100, 'sector': 'Tech'})
        self.assertEqual(self.position()['sector'], 'Tech')
        self.paper.edit_position(2, {'identifier': 'TEST', 'group': 'Virtuel', 'newGroup': 'PEA', 'sector': 'Énergie', 'shares': 2, 'pru': 100})
        moved = self.position('PEA')
        self.assertEqual((moved['sector'], moved['shares'], moved['pruQuote']), ('Énergie', 2, 100))
        self.assertTrue(all(t['group_name'] == 'PEA' for t in self.paper.portfolio(2)['trades']))

    def test_move_onto_existing_position_is_refused_and_sector_survives_buys(self):
        self.paper.create(2, 1000)
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'CTO', 'sector': 'Tech'})
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'CTO', 'sector': 'Autre'})
        self.assertEqual(self.position('CTO')['sector'], 'Tech')
        self.paper.trade(2, {'identifier': 'TEST', 'side': 'buy', 'shares': 1, 'price': 10, 'group': 'PEA'})
        with self.assertRaises(ValueError):
            self.paper.edit_position(2, {'identifier': 'TEST', 'group': 'PEA', 'newGroup': 'CTO', 'shares': 1, 'pru': 10})
        self.assertEqual({p['group'] for p in self.paper.portfolio(2)['positions']}, {'CTO', 'PEA'})


if __name__ == '__main__':
    unittest.main()
